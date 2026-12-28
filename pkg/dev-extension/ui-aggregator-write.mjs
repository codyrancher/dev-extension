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
//
// Since C4b, the page's remaining Kubernetes writes go the same way (`uiAggKubeWriteOr`): to one of the
// aggregator's resources, made there as the person, and through Steve as before only while the
// aggregator is not there to ask. A 404 or a 503 the apiserver answered for the object itself is marked
// so by the aggregator (`answeredBy: 'apiserver'`): the object is gone, or the apiserver could not make
// the change, and the same write through Steve would meet the same answer, so it is shown.
//
// Since P1.3 the page's reads of dev-api go the same way (`uiAggDevApiReadOr`, which devFetch calls for
// any GET on dev-api's service proxy): to the aggregator's devapis/proxy, which passes them to dev-api
// with the person, so that dev-api can tell who reads what before it refuses anyone it cannot (P1.4).
// "Not there" for a read is three answers nobody marked: a 404 (no aggregator here), a 405 (an aggregator
// released before P1.3, which refuses a GET there), and a 503 (it is not available, or dev-api could not
// be reached from it). A 404 or a 405 before the aggregator has served a read holds for the rest of the
// page's life (`uiAggReadRoad`): every later read goes by the service proxy without asking again. A 503
// sends only that read the other way, since it is something down for a moment, and a page held on the old
// road would lose its reads once dev-api refuses callers it cannot name there. So the road is chosen once
// per page, and never changes after: `unknown`, then `aggregator` or `absent`. A browser that loads a URL by
// itself (a picture, a video, a link, the hub's event stream, a preview's tarball) cannot fall back, so
// those take the aggregator's road only once a read has found it there (`uiAggDevApiLoadUrl`).

import {
  UI_AGG_GROUP, UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_DEVAPIS, UI_AGG_PROXY, UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER,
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

/** How long a write is held between asks while the aggregator is away, before the person is told. */
const UI_AGG_AWAY_PAUSES_MS = [1000, 2000, 4000];

/**
 * What to throw for a fallback that failed with `refused` after the aggregator answered `status`. A 503 is the
 * aggregator away for a moment, and `unproven` is dev-api refusing, before it does anything, a caller only the
 * aggregator can name: together they say come back shortly, not that this tab is old (`unproven`'s own words).
 */
function uiAggRefusal(status, refused) {
  return status === 503 && refused?.unproven ? Object.assign(new Error('Workbench is restarting, so this could not be done. Try again in a moment.'), { status, away: true }) : refused;
}

/**
 * Try `viaAggregator()`, and `viaFallback()` only when that failed as `absent` says: `{ via, answer }`,
 * or what the path that answered threw. `note` hears each attempt's outcome as `{ action, name, path,
 * status, why, at }`, where `why` says why the fallback was taken. A write neither road took because the
 * aggregator was away is held and sent again, since nothing was made.
 */
async function uiAggTry({ wait = (ms) => new Promise((done) => setTimeout(done, ms)), ...options }) {
  for (const pause of UI_AGG_AWAY_PAUSES_MS) {
    try {
      return await uiAggTryOnce(options);
    } catch (e) {
      if (!e?.away) {
        throw e;
      }
    }
    await wait(pause);
  }

  return uiAggTryOnce(options);
}

async function uiAggTryOnce({
  action, name, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(), absent = uiAggAbsent, fallbackPath = 'dev-api',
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
      action, name, path: fallbackPath, status, why: `ui-aggregator-api answered ${ status }: ${ String(e?.message || e) }`, at: at(),
    });

    try {
      return { via: fallbackPath, answer: await viaFallback() };
    } catch (refused) {
      throw uiAggRefusal(status, refused);
    }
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
 *   now?: () => number, wait?: (ms: number) => Promise<unknown>,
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

/** dev-api's service proxy on the local cluster, the base a page's read falls back to. */
const UI_AGG_DEV_API_BASE = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';

/** The aggregator's devapis/proxy on the local cluster, under either group a cluster may serve it as. */
const UI_AGG_DEVAPIS_AT = new RegExp(`^/k8s/clusters/local/apis/(?:${ [UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL].map((g) => g.replace(/\./g, '\\.')).join('|') })/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_DEVAPIS }/([a-z0-9][a-z0-9-]*)/${ UI_AGG_PROXY }(/[^?#]*)?(\\?[^#]*)?$`);

/**
 * A URL in the aggregator's devapis form as the same route on dev-api's service proxy, and any other URL
 * as it is: the inverse of `uiAggDevApiUrl`, so a page may hand devFetch either and its road is chosen there.
 *
 * @param {string} url
 * @returns {string}
 */
export function uiAggDevApiPlainUrl(url) {
  const match = UI_AGG_DEVAPIS_AT.exec(String(url || ''));

  return match ? `${ UI_AGG_DEV_API_BASE }/${ match[1] }${ match[2] || '' }${ match[3] || '' }` : url;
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
 *   now?: () => number, wait?: (ms: number) => Promise<unknown>,
 * }} options
 * @returns {Promise<any>}
 */
export async function uiAggDevApiWriteOr({ method, route, ...options }) {
  return (await uiAggTry({
    ...options, action: `${ method } ${ shapeOf(route) }`, name: route, absent: uiAggDevApiAbsent,
  })).answer;
}

/** The statuses that mean the aggregator's road for reads is not there, when nobody marked them (P1.3). */
export const UI_AGG_READ_ABSENT = [404, 405, 503];

/**
 * Which road this page's reads of dev-api take: `unknown` until the aggregator has answered one, then
 * `aggregator`, or `absent` when the first it answered was a 404 or a 405 nobody marked. Either holds for
 * the page's life. `why` says what made it absent.
 */
export const uiAggReadRoad = { state: 'unknown', why: '' };

/**
 * Forget an earlier `absent` decision so the next read tries ui-aggregator-api again: called when Cluster Setup
 * brings ui-aggregator-api up on a page that loaded before it existed, or when dev-api's service proxy answers 401
 * (meaning dev-api is up and requires caller identity from ui-aggregator-api).
 */
export function resetUiAggReadRoad() {
  if (uiAggReadRoad.state === 'absent') {
    uiAggReadRoad.state = 'unknown';
    uiAggReadRoad.why = '';
  }
}

/** Whether a failed read through devapis/proxy never reached dev-api: one of the three, and not marked as dev-api's. */
export function uiAggDevApiReadAbsent(error) {
  return UI_AGG_READ_ABSENT.includes(Number(error?.status)) && !error?.[UI_AGG_ANSWERED_BY];
}

/**
 * Make one read of dev-api: through ui-aggregator-api, and by dev-api's service proxy when the aggregator
 * is not there for reads (see the top of this file), or when `ready()` answers false (the page does not
 * know yet which group its cluster serves the aggregator as). Answers what the road that served it
 * answered, and throws what it threw: dev-api's own failure (marked) and the person's 403 are shown, never
 * sent again by the other road. Each read is noted as `{ resource: 'GET <route's shape>', path, status,
 * why, at }`, which `window.__devCalls.reads()` lists.
 *
 * @param {{
 *   route: string,
 *   ready?: () => Promise<boolean>,
 *   viaAggregator: () => Promise<any>, viaFallback: () => Promise<any>,
 *   note?: (read: { resource: string, path: 'ui-aggregator-api' | 'dev-api', status: number, why: string, at: string }) => void,
 *   now?: () => number,
 * }} options
 * @returns {Promise<any>}
 */
export async function uiAggDevApiReadOr({
  route, ready = async() => true, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(),
}) {
  const resource = `GET ${ shapeOf(route) }`;
  const at = () => new Date(now()).toISOString();
  const fallback = async(why, after = 0) => {
    try {
      const answer = await viaFallback();

      note({
        resource, path: 'dev-api', status: 200, why, at: at(),
      });

      return answer;
    } catch (e) {
      const status = Number(e?.status) || 0;

      if (status === 401 && uiAggReadRoad.state === 'absent') {
        resetUiAggReadRoad();
      }
      note({
        resource, path: 'dev-api', status, why: `${ why }; then dev-api: ${ String(e?.message || e) }`, at: at(),
      });
      throw uiAggRefusal(after, e);
    }
  };

  if (uiAggReadRoad.state === 'absent') {
    return fallback(uiAggReadRoad.why);
  }
  if (!(await ready())) {
    return fallback('which group ui-aggregator-api is served as is not known yet');
  }
  try {
    const answer = await viaAggregator();

    uiAggReadRoad.state = 'aggregator';
    note({
      resource, path: 'ui-aggregator-api', status: 200, why: '', at: at(),
    });

    return answer;
  } catch (e) {
    const status = Number(e?.status) || 0;

    if (!uiAggDevApiReadAbsent(e)) {
      // dev-api's own answer says the road is there; the apiserver's 403 or a network error says nothing of it.
      if (e?.[UI_AGG_ANSWERED_BY] === 'dev-api') {
        uiAggReadRoad.state = 'aggregator';
      }
      note({
        resource, path: 'ui-aggregator-api', status, why: String(e?.message || e), at: at(),
      });
      throw e;
    }
    const why = `ui-aggregator-api answered ${ status }: ${ String(e?.message || e) }`;

    // Only before the aggregator has served a read: after that a 404 is one being installed again, not one that is not there.
    if (status !== 503 && uiAggReadRoad.state === 'unknown') {
      Object.assign(uiAggReadRoad, { state: 'absent', why });
    }

    return fallback(why, status);
  }
}

/**
 * One read of dev-api's local service proxy answered as the Response itself, for a page module that reads its
 * status and headers (pod-state.ts): `uiAggDevApiReadOr`'s road, so through the aggregator from this page's first
 * read. The byte helper's road (`uiAggDevApiLoadUrl`) waits for another read to have found the aggregator, and a
 * page that reads only the agent pod's state (the drawer, a workspace's rail between its other reads) sent every
 * such read by the service proxy, which dev-api refuses at enforce. A failure is answered, not thrown: the caller
 * reads its status as before. Any other URL is fetched as it is.
 *
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {{
 *   ready?: () => Promise<boolean>,
 *   note?: (read: { resource: string, path: 'ui-aggregator-api' | 'dev-api', status: number, why: string, at: string }) => void,
 *   fetchFn?: (url: string, init?: RequestInit) => Promise<Response>,
 * }} [options]
 * @returns {Promise<Response>}
 */
export async function uiAggDevApiResponse(url, init = {}, { ready, note, fetchFn = (to, how) => fetch(to, how) } = {}) {
  const plain = uiAggDevApiPlainUrl(url);
  const forward = uiAggDevApiUrl(plain);

  if (!forward) {
    return fetchFn(plain, init);
  }
  // A failure thrown with its Response, so uiAggDevApiReadOr tells dev-api's own (marked) from no aggregator.
  const answer = async(to) => {
    const resp = await fetchFn(to, init);

    if (resp.ok) {
      return resp;
    }
    const body = await resp.clone().json().catch(() => null);
    const by = resp.headers.get(UI_AGG_ANSWERED_HEADER) || body?.[UI_AGG_ANSWERED_BY];

    throw Object.assign(new Error(String(body?.message || body?.error || `HTTP ${ resp.status }`)), { status: resp.status, response: resp, ...(by ? { [UI_AGG_ANSWERED_BY]: by } : {}) });
  };

  try {
    return await uiAggDevApiReadOr({
      route:         forward.route,
      ready,
      // Spelled when it goes, as devFetch does: the group may be chosen while `ready` waits.
      viaAggregator: () => answer(uiAggDevApiUrl(plain)?.url || forward.url),
      viaFallback:   () => answer(plain),
      note,
    });
  } catch (e) {
    if (e?.response) {
      return e.response;
    }
    throw e;
  }
}

/**
 * A URL on dev-api's local service proxy as a browser loads it by itself (an <img>, a <video>, a link, an
 * EventSource, a preview's fetch): the aggregator's devapis form once this page's reads have found the
 * aggregator there, and otherwise the URL as given, since nothing can fall back for those. Any other URL,
 * another cluster's dev-api among them, is answered as it is.
 *
 * @param {string} url
 * @returns {string}
 */
export function uiAggDevApiLoadUrl(url) {
  return (uiAggReadRoad.state === 'aggregator' && uiAggDevApiUrl(url)?.url) || url;
}

/**
 * One of C4b's resources under the cluster's apiserver (ui-aggregator-api/kube-writes.mjs): in
 * `namespace`, or cluster-scoped without one; an object by `name`, or the collection a create goes to
 * without one; and a subresource after it.
 *
 * @param {string} resource
 * @param {{ namespace?: string, name?: string, sub?: string }} [where]
 * @returns {string}
 */
export function uiAggKubePath(resource, { namespace = '', name = '', sub = '' } = {}) {
  return `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }${ namespace ? `/namespaces/${ namespace }` : '' }/${ resource }${ name ? `/${ encodeURIComponent(name) }` : '' }${ sub ? `/${ sub }` : '' }`;
}

/** Whether a failed write made as the person (C4b) never got the apiserver's answer: absent, and not marked as the apiserver's own. */
export function uiAggKubeAbsent(error) {
  return uiAggAbsent(error) && !error?.[UI_AGG_ANSWERED_BY];
}

/**
 * Make one of the page's Kubernetes writes: through ui-aggregator-api as the person (`viaAggregator`),
 * and through Steve as before (`viaSteve`) only while the aggregator is not there to ask. Answers what
 * the path that made it answered, and throws what it threw: a 403 is the person's, and is shown. Each
 * attempt is noted as `{ action: '<verb> <resource>', name, path: 'ui-aggregator-api' | 'steve', status,
 * why, at }`.
 *
 * @param {{
 *   action: string, name: string,
 *   viaAggregator: () => Promise<any>, viaSteve: () => Promise<any>,
 *   note?: (write: { action: string, name: string, path: 'ui-aggregator-api' | 'steve', status: number, why: string, at: string }) => void,
 *   now?: () => number,
 * }} options
 * @returns {Promise<any>}
 */
export async function uiAggKubeWriteOr({
  action, name, viaAggregator, viaSteve, note = () => {}, now = () => Date.now(),
}) {
  return (await uiAggTry({
    action, name, viaAggregator, viaFallback: viaSteve, note, now, absent: uiAggKubeAbsent, fallbackPath: 'steve',
  })).answer;
}
