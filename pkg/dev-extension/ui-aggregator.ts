/**
 * The page's client for ui-aggregator-api (step C1).
 *
 * ui-aggregator-api is a Kubernetes aggregated API, so the page reaches it the way it reaches any
 * Kubernetes resource: through Rancher's proxy to the local cluster, which impersonates the logged-in
 * Rancher user to the apiserver, which authenticates and authorizes them and forwards the request
 * with who they are (ui-aggregator-api/front-proxy.mjs). Not through dev-api's service proxy: that
 * path carries no identity, which is the whole reason this API exists.
 *
 * C1 moves no call here; this is the one resource there is, read where a person can see it (Settings,
 * About) and where a check can read it (`data-testid="settings-whoami"`).
 */
import { devFetch, clusterBase } from './api';
import { UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_WHOAMI } from './ui-aggregator-api/names.mjs';

/** Who the apiserver says the person is, as ui-aggregator-api heard it. */
export interface WhoAmI {
  username: string;
  uid?: string;
  groups: string[];
  extra: Record<string, string[]>;
  /** The common name of the front proxy's certificate the request arrived with. */
  frontProxy: string;
}

/** The resource's path under the cluster's apiserver. */
export const WHOAMI_PATH = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/${ UI_AGG_WHOAMI }`;

/**
 * GET whoami. Throws with the apiserver's own message when it cannot be answered: a 404 while the
 * APIService is not installed ("the server could not find the requested resource"), a 503 while it is
 * installed and not available, a 403 for a person whose rights do not reach it.
 */
export async function whoami(): Promise<WhoAmI> {
  const answer = await devFetch(`${ clusterBase('local') }${ WHOAMI_PATH }`, { timeoutMs: 10_000 });
  const info = answer?.status?.userInfo;

  if (!info?.username) {
    throw new Error(`${ WHOAMI_PATH } answered without a user`);
  }

  return {
    username:   String(info.username),
    ...(info.uid ? { uid: String(info.uid) } : {}),
    groups:     (info.groups || []).map(String),
    extra:      info.extra || {},
    frontProxy: String(answer.status.frontProxy || ''),
  };
}
