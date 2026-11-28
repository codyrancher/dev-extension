/**
 * The page's client for ui-aggregator-api (step C1).
 *
 * ui-aggregator-api is a Kubernetes aggregated API, so the page reaches it the way it reaches any
 * Kubernetes resource: through Rancher's proxy to the local cluster, which impersonates the logged-in
 * Rancher user to the apiserver, which authenticates and authorizes them and forwards the request
 * with who they are (ui-aggregator-api/front-proxy.mjs). Not through dev-api's service proxy: that
 * path carries no identity, which is the whole reason this API exists.
 *
 * C1 moved no call here: whoami is read where a person can see it (Settings, About) and where a check
 * can read it (`data-testid="settings-whoami"`). C2 moves the first change: a workspace's stop, made
 * as the person (`stopWorkspace`), with dev-api's route as the fallback while the aggregator is absent.
 */
import { devFetch, clusterBase, workspaceNamespace } from './api';
import { notePageWrite } from './page-calls';
import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_WHOAMI, UI_AGG_WORKSPACES, UI_AGG_SCALE,
} from './ui-aggregator-api/names.mjs';
import { uiAggOnGroup } from './ui-aggregator-group.mjs';
import { whenInstallNamesKnown } from './install-names';
import { uiAggWriteOr } from './ui-aggregator-write.mjs';

/** Who the apiserver says the person is, as ui-aggregator-api heard it. */
export interface WhoAmI {
  username: string;
  uid?: string;
  groups: string[];
  extra: Record<string, string[]>;
  /** The common name of the front proxy's certificate the request arrived with. */
  frontProxy: string;
}

/** The resource's path under the cluster's apiserver, in the group the cluster uses. */
export let WHOAMI_PATH = '';

uiAggOnGroup(() => {
  WHOAMI_PATH = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/${ UI_AGG_WHOAMI }`;
});

/**
 * GET whoami. Throws with the apiserver's own message when it cannot be answered: a 404 while the
 * APIService is not installed ("the server could not find the requested resource"), a 503 while it is
 * installed and not available, a 403 for a person whose rights do not reach it.
 */
export async function whoami(): Promise<WhoAmI> {
  await whenInstallNamesKnown();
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

/** A workspace's scale under the cluster's apiserver: in its own namespace, as the RBAC that grants it is. */
export function workspaceScalePath(name: string): string {
  return `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ workspaceNamespace(name) }/${ UI_AGG_WORKSPACES }/${ encodeURIComponent(name) }/${ UI_AGG_SCALE }`;
}

/**
 * Scale a workspace as the person: a merge patch of its scale, which the apiserver authorizes as them
 * (`patch workspaces/scale` in its namespace) and ui-aggregator-api makes as them (`patch
 * deployments/scale` there). Throws with the status: a 403 names what they may not do.
 */
export function scaleWorkspace(name: string, replicas: 0 | 1): Promise<unknown> {
  return devFetch(`${ clusterBase('local') }${ workspaceScalePath(name) }`, {
    method:    'PATCH',
    headers:   { 'Content-Type': 'application/merge-patch+json' },
    body:      JSON.stringify({ spec: { replicas } }),
    timeoutMs: 20_000,
  });
}

/**
 * Stop a workspace as the person, through ui-aggregator-api; `fallback` (dev-api's route) only when
 * the aggregator is not there to ask (ui-aggregator-write.mjs). Answers the path that stopped it, and
 * notes it for `window.__devCalls.writes()`.
 */
export function stopWorkspace(name: string, fallback: () => Promise<unknown>): Promise<'ui-aggregator-api' | 'dev-api'> {
  return uiAggWriteOr({
    action: 'stop', name, viaAggregator: () => scaleWorkspace(name, 0), viaFallback: fallback, note: notePageWrite,
  });
}
