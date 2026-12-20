// How the page opens its streams through ui-aggregator-api while it is still being rolled out (step C5):
// the aggregator first, and dev-api's service proxy - the road every stream took before - only for an
// open that learned the aggregator is absent. A plain module, importing only plain modules, so the tests
// run it with fakes; events.ts, chat-conversation.ts, PodTerminal.vue and pod-state.ts wire it.
//
// The two roads end at the same route of dev-api's, so a stream's address differs only in its base:
//   ui-aggregator-api  /k8s/clusters/local/apis/<group>/<version>/namespaces/dev-system/streams/<kind>/proxy<route>
//   dev-api            /k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy<route>
// and the ask stays in the route's path (socket-ask.mjs) on both, since an upgrade's query is lost on
// the second.
//
// "Absent" is what it is for every other call that moved (ui-aggregator-write.mjs): a 404 or a 503 that
// neither dev-api nor the apiserver answered for the object - the group not served, an older aggregator
// pod in a roll that does not know streams, the APIService unavailable. Every other answer keeps the
// stream on the aggregator's road: a 403 is the person's, and is not routed around.
//
// A WebSocket cannot say why its handshake was refused: the browser shows the page a close (1006) and
// nothing else. So after a socket through the aggregator closed without ever opening, the page asks once,
// with a plain GET of the same path, which the aggregator answers 426 ("open it with an upgrade") without
// asking dev-api; the apiserver answers it 404 or 503 when the aggregator is absent, as it would have the
// upgrade. Only then, and only before a stream has opened, does the page take the other road: a stream
// that opened and dropped is opened again on the aggregator's road, never moved mid-stream. Nothing is
// remembered: the next open tries the aggregator first again, so an absent aggregator costs a refused
// handshake and one GET per open, and a present one costs nothing.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_STREAMS, UI_AGG_PROXY,
} from './ui-aggregator-api/names.mjs';
import { uiAggOnGroup, uiAggGroupChosen, uiAggGroupReady } from './ui-aggregator-group.mjs';
import { uiAggKubeAbsent } from './ui-aggregator-write.mjs';

/** The two roads' bases, under Rancher's proxy to the local cluster, where the agent pod and dev-api are. */
export let UI_AGG_STREAMS_BASE = '';

uiAggOnGroup(() => {
  UI_AGG_STREAMS_BASE = `/k8s/clusters/local/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_STREAMS }`;
});

export const UI_AGG_STREAM_DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';

/**
 * Whether the page knows which group its cluster serves the aggregator as (`Known`, now; `Ready`, waiting a few
 * seconds at most). Until then a stream's address names the first group, whose path a cluster that serves the
 * neutral one refuses with the apiserver's 404, which a socket's handshake never shows the page.
 */
export const uiAggStreamGroupKnown = uiAggGroupChosen;
export const uiAggStreamGroupReady = uiAggGroupReady;

/** The page's streams, as the aggregator names them (ui-aggregator-api/streams.mjs). */
export const UI_AGG_STREAM_KINDS = ['hub', 'chat', 'terminal', 'agents', 'machine-terminal'];

/**
 * A stream's address on a road: `kind` (one of UI_AGG_STREAM_KINDS) and dev-api's `route` for it, its
 * ask in the path (or, for the agents' event stream, its query). `origin` is put in front: `wss://host`
 * for a socket, '' for a fetch on the page's own origin.
 *
 * @param {string} kind
 * @param {string} route
 * @param {'ui-aggregator-api' | 'dev-api'} [road]
 * @param {string} [origin]
 * @returns {string}
 */
export function uiAggStreamUrl(kind, route, road = 'ui-aggregator-api', origin = '') {
  if (!UI_AGG_STREAM_KINDS.includes(kind)) {
    throw new Error(`"${ kind }" is not a stream the page opens.`);
  }

  return road === 'dev-api' ? `${ origin }${ UI_AGG_STREAM_DEV_API }${ route }` : `${ origin }${ UI_AGG_STREAMS_BASE }/${ kind }/${ UI_AGG_PROXY }${ route }`;
}

/**
 * What an answer from the aggregator's road says about it: `{ absent, status, why }`. Reads the body
 * only of a 404 or a 503, which is where the mark is (`answeredBy`), so a stream's own 200 is left to run.
 *
 * @param {{ status: number, json: () => Promise<any>, statusText?: string }} response
 */
export async function uiAggStreamAnswer(response) {
  const status = Number(response?.status) || 0;
  let body = null;

  if (status === 404 || status === 503) {
    try {
      body = await response.json();
    } catch {
      body = null;
    }
  }
  const said = body?.message || body?.error || response?.statusText || '';

  return {
    absent: uiAggKubeAbsent({ status, answeredBy: body?.answeredBy }),
    status,
    why:    `ui-aggregator-api answered ${ status }${ said ? `: ${ said }` : '' }`,
  };
}

/**
 * Why a socket through the aggregator closed without opening: one plain GET of the same path on the
 * page's origin (`socketUrl` with its `wss://host` taken off). Resolves `{ absent, status, why }`;
 * a network error is not an absent aggregator (status 0). Never rejects.
 *
 * @param {string} socketUrl
 * @param {{ fetch?: typeof fetch }} [options]
 */
export async function uiAggStreamProbe(socketUrl, { fetch = globalThis.fetch } = {}) {
  try {
    return await uiAggStreamAnswer(await fetch(String(socketUrl).replace(/^wss?:\/\/[^/]+/, ''), { headers: { accept: 'application/json' } }));
  } catch (e) {
    return { absent: false, status: 0, why: `the road through ui-aggregator-api could not be asked about: ${ e?.message || e }` };
  }
}
