/**
 * The Dev product's half of the Claude Harness, expressed in Kubernetes.
 *
 * A workspace is a namespace `dev-<name>` holding a Deployment and a Service, all three
 * labelled with the workspace's name so the list can find them again. Starting and stopping is
 * scaling the Deployment between one replica and none, which is the Kubernetes shape of the
 * harness's `docker start` / `docker stop`; deleting is deleting the namespace, so nothing can
 * be left behind by a resource this file forgot it created.
 *
 * The harness calls this a project. It is a workspace here because Rancher already has
 * projects, and they are a different thing living one nav entry away (see config/constants).
 * The `dev-` namespace prefix is unaffected: that names the product, not the concept.
 *
 * Everything goes through the browser's own Rancher session: same-origin `fetch` against
 * Steve on `/k8s/clusters/<cluster>/v1`, with the CSRF header the API wants on writes. There
 * is no controller and no credential anywhere in here.
 */
import { reactive } from 'vue';
import {
  UI_AGG_ANSWERED_BY, UI_AGG_CLOUD_CREDENTIALS, UI_AGG_PROPAGATE, UI_AGG_CLOUD_NAMESPACE, UI_AGG_GROUP_VERSION,
  UI_AGG_ANSWERED_HEADER, UI_AGG_INSTALLATION_VALUES, UI_AGG_VALUES_ANNOTATION, UI_AGG_VALUES_PREFIX,
} from './ui-aggregator-api/names.mjs';
import {
  uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiReadOr, uiAggDevApiPlainUrl, uiAggDevApiLoadUrl, uiAggDevApiResponse, uiAggKubePath, uiAggKubeWriteOr,
} from './ui-aggregator-write.mjs';
import { uiAggGroupReady } from './ui-aggregator-group.mjs';
// A cycle (install-names.ts reads through devFetch), used only inside a function, after both have loaded.
import { whenInstallNamesKnown } from './install-names';
import { uiAggOwnerName } from './ui-aggregator-api/owner-name.mjs';
import {
  countPageCall, notePageRead, notePageWrite,
} from './page-calls';
import { source } from './source-cache.mjs';
import { forgetPod } from './pod-memo.mjs';
import { note } from './dev-log.mjs';
import { sharedRead } from './read-pacing.mjs';
import {
  LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER, APP_INSTANCE,
} from './config/constants';
import { noteRancherAnswer } from './session-guard';
import { meRecordPlace } from './me-record.mjs';
import { holdForAdmin } from './admin-hold.mjs';
import { workspaceNamespace } from './api-workspaces';
import { resetUiAggRetries } from './api-bootstrap';

// The labels live in config/constants now, beside the Apps Plus names that use them; re-exported
// so the components that always imported them from here keep working.
export { LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER };

// The `local` cluster, like the pod this dev server runs in. The product shows no cluster
// switcher, so there is nothing that could make this a choice.
/**
 * The cluster every call below is about.
 *
 * A workspace can be hosted on any cluster this Rancher manages, not only the one Rancher runs
 * in, so this is a variable rather than a constant. It is read at call time by the eighty-odd
 * template strings that build a URL, which is why setting it is enough and none of them takes a
 * cluster of its own.
 *
 * One at a time, deliberately. A page is about one workspace, and a workspace is in one cluster,
 * so opening one sets this before it asks anything else and every request that follows agrees.
 * The one thing that is genuinely about several clusters is listing workspaces, and that takes
 * its cluster explicitly (see listWorkspaces) rather than moving this under its own feet.
 */
export const DEFAULT_CLUSTER = 'local';

let currentCluster = DEFAULT_CLUSTER;
let BASE = clusterBase(DEFAULT_CLUSTER);

export function clusterBase(cluster: string): string {
  return `/k8s/clusters/${ cluster }`;
}

export function activeBase(): string {
  return BASE;
}

/** Point every call that follows at a cluster. Called when a workspace is opened. */
export function setCluster(cluster: string): void {
  currentCluster = cluster || DEFAULT_CLUSTER;
  BASE = clusterBase(currentCluster);
}

export function activeCluster(): string {
  return currentCluster;
}

/** One cluster this Rancher manages, with enough of its capacity to choose between them. */
export type ClusterHealth = 'ok' | 'warn' | 'error';

export interface DevCluster {
  id: string;
  name: string;
  state: string;
  /** Whether it has room for another workspace: memory and disk, nothing else. */
  health: ClusterHealth;
  /** What is short, worst first; empty when there is room. */
  issues: string[];
  /** The same, as the footer's status words it (footer-status.mjs): which, how much is free, and how short. */
  tight?: { what: 'memory' | 'disk'; free: string; health: 'warn' | 'error' }[];
  /** Bytes not asked for by anything, or 0 where the cluster does not say. */
  memoryFree: number;
  /** What the cluster has in all, so what is free can be drawn as a share of it. */
  memoryTotal: number;
  diskFree: number;
  diskTotal: number;
}

/**
 * Kubernetes quantities as a number of bytes.
 *
 * They arrive as `65166836Ki`, `518Mi` or a bare `466047163641`, and the difference between the
 * three is a suffix rather than a scale anyone would guess. Binary units, which is what the
 * suffix means: Ki is 1024, not 1000.
 */
function bytes(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)([KMGTP]i?)?$/.exec(String(quantity || '').trim());

  if (!match) {
    return 0;
  }

  const scale: Record<string, number> = {
    Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5,
    K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15,
  };

  return Number(match[1]) * (scale[match[2] || ''] || 1);
}

/**
 * The clusters a workspace could be hosted on, with what is left on each.
 *
 * Memory comes from Rancher's own view of a cluster, which knows both what its nodes can offer
 * and what the pods already on it have asked for. Disk does not: Rancher does not carry
 * ephemeral storage at the cluster level, so the nodes are asked, and what is reported is what
 * they can allocate rather than what is unclaimed - almost nothing requests ephemeral storage,
 * so the two are the same number in practice and the difference is worth knowing about.
 *
 * A cluster that cannot be reached is still offered, with no numbers beside it. It is a cluster
 * somebody may still want, and refusing to list it would be this page deciding that for them.
 */
/**
 * What one node has free right now, from its kubelet.
 *
 * The stats summary is the one place both numbers are actually measured: memory available to new
 * work and the bytes left on the node's filesystem, sampled every ten seconds or so. Rancher's own
 * `allocatable - requested` is what pods have *asked* for, which changes when a pod is scheduled
 * and at no other time - a sidebar drawn from it sat still while a build filled the disk.
 */
async function nodeLive(cluster: string, node: string): Promise<{ memory: number; memoryTotal: number; disk: number; diskTotal: number } | null> {
  // Bounded: a kubelet the proxy cannot reach answers in minutes, and a sidebar that waits on
  // it would show nothing for that long. Past a few seconds the requests-based figures stand in.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  const summary = await devFetch(`${ clusterBase(cluster) }/api/v1/nodes/${ node }/proxy/stats/summary`, { signal: abort.signal }).catch(() => null).finally(() => clearTimeout(timer));
  const memory = Number(summary?.node?.memory?.availableBytes);
  const disk = Number(summary?.node?.fs?.availableBytes);
  // What the node has in all: the kubelet says so for the disk; for memory it is what is in use
  // plus what is available, which is the same number the node's capacity reports.
  const memoryTotal = Number(summary?.node?.memory?.workingSetBytes) + memory;
  const diskTotal = Number(summary?.node?.fs?.capacityBytes);

  return Number.isFinite(memory) && Number.isFinite(disk) ? {
    memory, disk, memoryTotal: Number.isFinite(memoryTotal) ? memoryTotal : 0, diskTotal: Number.isFinite(diskTotal) ? diskTotal : 0,
  } : null;
}

/**
 * Whether a workspace's cluster is no longer registered in this Rancher.
 *
 * Asked before hunting for a pod that cannot exist. Read from /v3/clusters rather than from a
 * pod lookup's failure, because "no cluster" and "a cluster that did not answer in time" are
 * different things to tell somebody: the first will not pass on its own.
 */
export async function missingCluster(id: string): Promise<boolean> {
  if (!id || id === 'local') {
    return false;
  }
  const response = await devFetch('/v3/clusters', { timeoutMs: 8000 }).catch(() => null);

  // A reply that did not arrive proves nothing; only a list that came back and lacks it does.
  return !!response?.data && !response.data.some((cluster: Json) => cluster.id === id);
}

/**
 * Rancher's cluster list, read once for everything one sweep of the sidebar wants it for - the
 * clusters' room, the Ranchers, the downstream APIs - which was three reads of it a sweep. Shared
 * while it runs and for a few seconds after; a failure is not kept.
 */
const clustersRead: (key: string) => Promise<Json> = sharedRead(() => devFetch('/v3/clusters'), 10_000);

export function readClusters(): Promise<Json> {
  return clustersRead('');
}

export async function listClusters(): Promise<DevCluster[]> {
  const response = await readClusters().catch(() => null);
  /*
   * Active, and also errored-but-still-measurable.
   *
   * `active` alone drops exactly the clusters this product makes: a standalone Rancher instance
   * takes its own cluster over, the parent's cluster agent is dropped, and the parent's view of
   * it goes to `error` and stays there - by design, and `instanceTarget` in ranchers.ts calls
   * the instance ready on the node's own evidence. But its cluster then vanished from here, so
   * the sidebar's row lost its health dot and its memory and disk meters: not an error anybody
   * could see, just an absence where something used to be, on the row of the Rancher somebody
   * had just built. The proxy still answers for such a cluster (its nodes read fine), so the
   * reads below still work.
   *
   * `allocatable.memory` is the guard rather than the state: a cluster the parent has real
   * capacity figures for is one it has genuinely seen, while one that never provisioned reports
   * nothing and would come back as zero bytes free - which `roomHealth` would then call low and
   * paint red, inventing a problem out of an absence.
   */
  const clusters = (response?.data || []).filter((cluster: Json) => cluster.state === 'active'
    || (cluster.state === 'error' && bytes(cluster.allocatable?.memory) > 0));

  return Promise.all(clusters.map(async(cluster: Json) => {
    const nodes = await devFetch(`${ clusterBase(cluster.id) }/v1/nodes`).catch(() => null);

    // Measured first; the requests-based figures below are the fallback for a cluster whose
    // kubelets cannot be asked through the proxy.
    const live = await Promise.all((nodes?.data || []).map((node: Json) => nodeLive(cluster.id, node.metadata?.name)));

    if (live.length && live.every(Boolean)) {
      const sum = (key: 'memory' | 'memoryTotal' | 'disk' | 'diskTotal') => live.reduce((total, node) => total + (node as Record<string, number>)[key], 0);

      const room = {
        memoryFree: sum('memory'), memoryTotal: sum('memoryTotal'), diskFree: sum('disk'), diskTotal: sum('diskTotal'),
      };

      return {
        id:    cluster.id,
        name:  cluster.name || cluster.id,
        state: cluster.state,
        ...roomHealth(room),
        ...room,
      };
    }

    // Only now the cluster's every pod, which is what the fallback needs and the measurement does
    // not: it was read beside the nodes on every sweep and thrown away whenever the kubelets answered.
    const pods = await devFetch(`${ clusterBase(cluster.id) }/v1/pods`).catch(() => null);
    const memoryFree = Math.max(0, bytes(cluster.allocatable?.memory) - bytes(cluster.requested?.memory));

    const allocatable = (nodes?.data || [])
      .reduce((total: number, node: Json) => total + bytes(node.status?.allocatable?.['ephemeral-storage']), 0);

    // What the pods on it have asked for, summed here because Rancher's own `requested` carries
    // cpu, memory and pods and not this. Almost nothing requests ephemeral storage, so this is
    // usually nothing at all - but a cluster where something does would otherwise be offered as
    // having room it has already given away.
    const requested = (pods?.data || [])
      .flatMap((pod: Json) => pod.spec?.containers || [])
      .reduce((total: number, container: Json) => total + bytes(container.resources?.requests?.['ephemeral-storage']), 0);

    const room = {
      memoryFree, memoryTotal: bytes(cluster.allocatable?.memory), diskFree: Math.max(0, allocatable - requested), diskTotal: allocatable,
    };

    return {
      id:    cluster.id,
      name:  cluster.name || cluster.id,
      state: cluster.state,
      ...roomHealth(room),
      ...room,
    };
  }));
}

/**
 * Whether a cluster has room, which is the only thing this list is asked about.
 *
 * Not the health of what is on it: a preview pod that failed to build, or a Job that ended
 * badly, says nothing about whether a workspace can be started here, and colouring the row for
 * it made every cluster red for something nobody was going to act on. A workspace clones
 * rancher/dashboard, installs it and compiles it; these are the numbers under which that is a
 * thing that fails partway rather than a thing that is slow.
 */
/*
 * How little is too little, as a share of the machine and not as a number of bytes.
 *
 * These were absolute - 4 GiB of memory, 20 GiB of disk - which says nothing without knowing
 * how big the node is. A 7.5 GiB node with 3.7 GiB free is half empty and was being reported
 * as "low on memory: 3.7 GiB free", which is the kind of warning that teaches people to ignore
 * warnings; the same 3.7 GiB on a 128 GiB node is genuinely nearly full and was silent.
 *
 * The floor is the second half of it, because a proportion alone has the opposite failure: 10%
 * of a very large node is still gigabytes, and 10% of a very small one is not enough to start
 * anything. A cluster is low when either is true.
 */
const LOW = {
  memory: { share: 0.15, floor: 1 * 1024 ** 3 },
  disk:   { share: 0.10, floor: 5 * 1024 ** 3 },
};

/** Below this share, or this floor, it is not "getting low" any more. */
const CRITICAL = 0.45;

function roomHealth(cluster: Pick<DevCluster, 'memoryFree' | 'memoryTotal' | 'diskFree' | 'diskTotal'>): { health: ClusterHealth; issues: string[]; tight: NonNullable<DevCluster['tight']> } {
  const issues: string[] = [];
  const tight: NonNullable<DevCluster['tight']> = [];
  let health: ClusterHealth = 'ok';
  const look = (free: number, total: number, low: { share: number; floor: number }, what: 'memory' | 'disk') => {
    // A cluster that does not say what it has is not a cluster with nothing left.
    if (!total || !free) {
      return;
    }

    const share = free / total;
    const scarce = share < low.share || free < low.floor;
    const critical = share < low.share * CRITICAL || free < low.floor * CRITICAL;

    if (critical) {
      health = 'error';
      issues.unshift(`${ what }: ${ readableBytes(free) } free`);
      tight.unshift({ what, free: readableBytes(free), health: 'error' });
    } else if (scarce) {
      health = health === 'error' ? health : 'warn';
      issues.push(`low on ${ what }: ${ readableBytes(free) } free`);
      tight.push({ what, free: readableBytes(free), health: 'warn' });
    }
  };

  look(cluster.memoryFree, cluster.memoryTotal, LOW.memory, 'memory');
  look(cluster.diskFree, cluster.diskTotal, LOW.disk, 'disk');

  return { health, issues, tight };
}

/** A byte count as a person reads it, which is one number and one unit. */
export function readableBytes(value: number): string {
  if (!value) {
    return 'unknown';
  }

  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let scaled = value;
  let unit = 0;

  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }

  return `${ scaled >= 10 || unit === 0 ? Math.round(scaled) : scaled.toFixed(1) } ${ units[unit] }`;
}

/**
 * Ask Steve for the labelled things only, rather than for everything.
 *
 * Two query parameters that look like the same feature, and only one of them is: Steve
 * ignores Kubernetes' `labelSelector` and answers with the whole collection anyway (asked for
 * this label, it hands back all two dozen namespaces of this cluster, workspace or not),
 * while its own `filter` does the work, and matches a value exactly rather than by substring.
 *
 * It is an optimisation and only that. Every caller of it filters what comes back as well,
 * because a Steve that ignored this parameter would answer with everything, and that
 * browser-side pass is what keeps such a Steve a slower list rather than a wrong one. Neither
 * half is redundant: this one is the saving, the one below it is the guarantee.
 */

/**
 * The one container in a workspace's pod. Named here rather than after the template because
 * the terminal has to address it, and a name that varies would make that a lookup.
 */
export const WORKSPACE_CONTAINER = 'workspace';

export type WorkspaceState = 'running' | 'stopped' | 'starting' | 'creating' | 'removing' | 'error';

/**
 * What a workspace is for (workspace-identity.mjs): since step 17 its Installation's labels, which
 * dev-api puts on its row; `labelled: false` for a tree read off its name, or an Installation with none.
 */
export interface WorkspaceIdentity {
  kind: 'review' | 'fix' | 'bug' | 'other';
  pr?: number;
  issue?: number;
  bug?: string;
  leased: boolean;
  labelled?: boolean;
}

export interface DevWorkspace {
  /** The GitHub repository this workspace is for; rancher/dashboard unless it says otherwise. */
  repo?: string;
  /** What it is for: its kind, pull request, issue or bug, and whether it is leased. Read it with identityOf. */
  identity?: WorkspaceIdentity;
  /** The cluster it is hosted on, from its namespace's label. See LABEL_CLUSTER. */
  cluster: string;
  name: string;
  /** A human label beyond the name - the issue or PR title an action was started from, if any. */
  title: string;
  namespace: string;
  /** The Apps Plus App it is an installation of. Kept even when that App no longer exists. */
  app: string;
  /** The sidebar role its Installation asks for, over the one its name implies. See LABEL_ROLE. */
  role?: string;
  /** What it serves, and how to speak to it. From the namespace's annotations; see constants. */
  port: number;
  scheme: string;
  /** A static preview (see apps.ts): a build to look at, with no shell, ports or conversations of its own. */
  preview: boolean;
  state: WorkspaceState;
  createdAt: string;
  /**
   * The image the Deployment actually runs, which is not always the template's: anything can
   * edit a Deployment after this created it, and a page that reads the image back off the
   * template would go on describing a container that is no longer there.
   */
  image: string;
  /** What the Deployment is scaled to, and what it actually has. */
  replicas: number;
  ready: number;
  /** The owner key (e.g. `local---u-4xw7c`), when known. */
  owner?: string;
  /** Human-readable display name of the workspace owner, when known. */
  ownerDisplayName?: string;
  /** Whether the owner's Workbench access has been removed. */
  ownerRemoved?: boolean;
  /** Caller's role on a shared workspace (`collaborator` or `viewer`), when returned by `?scope=shared`. */
  shareRole?: 'owner' | 'collaborator' | 'viewer' | 'admin';
  /** Whether the current person has opened this shared workspace (`POST /workspaces/:w/seen`). */
  seen?: boolean;
  /** Cost of the current person's own conversations in a shared workspace. */
  yourCost?: number;
  /**
   * Which minute of a long start this is in, in the pod's own words.
   *
   * A workspace that clones a repository, installs it and compiles it is Starting for several
   * minutes, and "Starting" for four minutes is indistinguishable from broken. The pod knows
   * the difference between pulling an image, waiting to be scheduled, crash-looping and simply
   * taking a while, so this carries whichever of those it is.
   */
  detail: string;
}

/** A workspace's Service, as it exists rather than as its template described it. No node port since multi-user P1.10. */
export interface DevService {
  name: string;
  port: number;
}

// Steve hands back plain JSON with no types worth importing, and narrowing it here would only
// be a second description of the same shapes. The accessors below are the narrowing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;
// The Vuex store, for the calls that go through Apps Plus's models. See apps.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Store = any;

function csrfHeader(): Record<string, string> {
  const match = document.cookie.match(/(?:^|;\s*)CSRF=([^;]*)/);

  return { 'X-Api-Csrf': match ? decodeURIComponent(match[1]) : 'CSRF' };
}

/**
 * Same-origin request to Rancher, with the CSRF header on anything that writes.
 *
 * Rancher rejects a write without it, and the value is the CSRF cookie the session already
 * set, so this needs nothing the page does not have.
 */
/**
 * The statuses a service that is coming back up answers with, as opposed to a real refusal.
 *
 * 502/503/504 from Rancher's proxy mean "nothing is listening behind this yet", which is what the
 * proxy says for the seconds a Deployment takes to replace a pod. 404 is NOT here: the proxy
 * answers that for a service that does not exist, and retrying it would only slow down the honest
 * answer.
 */
const COMING_BACK = new Set([502, 503, 504]);

/**
 * One short retry, and only for the one service this is about.
 *
 * It was three, backing off to 4.1 seconds in total, and that was the wrong trade. A page load
 * makes many of these calls, so while dev-api really was rolling every few minutes each one of
 * them stopped failing fast and started hanging - and the page that used to draw with a gap drew
 * nothing for tens of seconds. Masking a blip is worth about a third of a second; past that the
 * honest answer, drawn quickly, is better than the right answer nobody waited for.
 */
const RETRY_PAUSE_MS = [300];

/** The in-cluster API, which is the only thing here that is replaced underneath a page. */
const PROXIED_API = '/services/http:dev-api:8080/proxy';

/** What a 401 that dev-api could not prove the caller of means to the person (P1.3): a tab from before the aggregator carried them. */
export const UNPROVEN_MESSAGE = 'This tab predates Workbench\'s update; reload the page.';

/**
 * A URL on the local dev-api that a browser loads by itself (an <img>, a <video>, a link, an EventSource,
 * a preview's tarball): the aggregator's form once this page's reads have found the aggregator, else the
 * service proxy's (ui-aggregator-write.mjs). The one place those are spelled, since nothing falls back for them.
 */
export function devApiLoadUrl(url: string): string {
  return uiAggDevApiLoadUrl(url);
}

/**
 * Whether this page knows which group its cluster serves ui-aggregator-api as, before a read goes there (P1.3).
 * Asks the cluster if nobody has yet: the install gate asks only on an administrator's page, and a person's reads
 * need the answer as much. Waits a few seconds at most, once; until it is known, reads go by the service proxy.
 */
function devApiReadsReady(): Promise<boolean> {
  whenInstallNamesKnown().catch(() => false);

  return uiAggGroupReady();
}

/** Whether dev-api itself answered a failed call with this status, rather than the road to it: its 404 says the thing is gone. */
export function devApiSaid(error: any, status: number): boolean {
  return error?.status === status && error?.[UI_AGG_ANSWERED_BY] === 'dev-api';
}

/**
 * One read of the local dev-api answered as the Response, for a module that reads its status and headers itself
 * (pod-state.ts): devFetch's road for a read, through ui-aggregator-api from this page's first read (P1.3).
 */
export function devApiResponse(url: string, init: RequestInit = {}): Promise<Response> {
  return uiAggDevApiResponse(url, init, { ready: devApiReadsReady, note: notePageRead });
}

export async function devFetch(path: string, init?: RequestInit & { timeoutMs?: number; direct?: boolean }): Promise<Json> {
  const { timeoutMs, direct, ...rest } = init || {};
  const write = !!rest.method && rest.method !== 'GET';

  // Multi-user phase 3, N=45: a route that is not the person's own waits for the shell's answer, and goes only on an
  // administrator's page; anyone else's is refused here, unsent (admin-hold.mjs). The pages draw before that answer.
  await holdForAdmin(path, rest.method);
  /*
   * Since step C4a a write to dev-api goes through ui-aggregator-api, which tells dev-api who the person
   * is: the same route, query and body, to the aggregator's devapis/proxy through Rancher's proxy, and
   * by dev-api's service proxy only when the write never reached dev-api (ui-aggregator-write.mjs).
   * Since P1.3 a read does too, and falls back when the aggregator is not there for reads (an aggregator
   * released before P1.3 answers 405). Here, so every request to dev-api - a dozen modules make them -
   * goes this way without each having to remember to; `direct` is each road's own request. A URL already
   * in the aggregator's form (devApiLoadUrl's) is taken back to the service proxy's, so its road is chosen here.
   */
  const plain = direct ? path : uiAggDevApiPlainUrl(path);
  const forward = direct ? null : uiAggDevApiUrl(plain);
  /*
   * The aggregator's URL names the group the cluster serves it as, which install-names.ts may choose after this
   * call began: so it is spelled when the request goes, and one sent to a group the page has since moved off is
   * sent again to the chosen one. Its 404 would otherwise read as "no aggregator", and put every read of the
   * page's life on the service proxy, which refuses them at enforce (a cluster that registered `.internal`).
   */
  const viaAggregator = async() => {
    const sent = uiAggDevApiUrl(plain)?.url || '';

    try {
      return await devFetch(sent, { ...init, direct: true });
    } catch (e) {
      const chosen = uiAggDevApiUrl(plain)?.url || '';

      if (chosen && chosen !== sent) {
        return devFetch(chosen, { ...init, direct: true });
      }
      throw e;
    }
  };

  if (forward && write) {
    return uiAggDevApiWriteOr({
      method:        String(rest.method).toUpperCase(),
      route:         forward.route,
      // A write waits for the group as a read does: the first moments of a page make some (preferences).
      viaAggregator: async() => {
        await devApiReadsReady();

        return viaAggregator();
      },
      viaFallback: () => devFetch(plain, { ...init, direct: true }),
      note:        notePageWrite,
    });
  }
  if (forward) {
    return uiAggDevApiReadOr({
      route:         forward.route,
      ready:         devApiReadsReady,
      viaAggregator,
      viaFallback:   () => devFetch(plain, { ...init, direct: true }),
      note:          notePageRead,
    });
  }
  // A caller that says how long it is willing to wait gets to stop waiting. Without this every
  // request inherits the browser's own patience, which is most of a minute: a workspace whose
  // cluster has been unregistered made this page sit for seventeen seconds before it drew
  // anything, because the pod lookup went to a proxy with nothing behind it.
  const stop = timeoutMs ? new AbortController() : null;
  const timer = stop ? setTimeout(() => stop.abort(), timeoutMs) : null;
  let resp;

  try {
    resp = await fetch(path, {
      ...rest,
      ...(stop ? { signal: stop.signal } : {}),
      headers: {
        'Content-Type': 'application/json',
        Accept:         'application/json',
        ...(write ? csrfHeader() : {}),
        ...(rest.headers || {}),
      },
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
  // Rancher refusing this tab's session is the shell's to act on, and the shell hears only its own store's requests.
  noteRancherAnswer({ status: resp.status, cattleAuth: resp.headers.get('x-api-cattle-auth') });
  const data = await resp.json().catch(() => ({}));

  if (!resp.ok) {
    /*
     * A service that is restarting is not a service that said no.
     *
     * Every open tab rewrites the dev-api ConfigMap on load with the `server.mjs` its own bundle
     * carries, and deletes the pod to pick it up - so two tabs on different releases roll that
     * Deployment between them, and for the ten or twenty seconds each roll takes, the proxy in
     * front of it answers 503 with no endpoints. Measured on a cluster with tabs on four releases
     * open: the pod killed and replaced every couple of minutes, and in that window `my-work`
     * answered 500 on a fix, a workspace page said its pod was not answering while the pod was
     * perfectly healthy, and every page had to be loaded twice.
     *
     * A version stamp on that ConfigMap stops the rolling (ensureWorkspaceApi), but only between
     * tabs that both carry it - a tab older than that change cannot be taught anything. So the
     * read side gives up more slowly than the restart takes, which makes the whole class of
     * failure invisible rather than merely rarer. Reads only: a retried write is a write that may
     * happen twice.
     */
    const retriable = !write
      && COMING_BACK.has(resp.status)
      && path.includes(PROXIED_API)
      && (rest as { retried?: number }).retried === undefined;

    if (retriable) {
      for (const pause of RETRY_PAUSE_MS) {
        await new Promise((done) => setTimeout(done, pause));

        try {
          return await devFetch(path, { ...init, retried: 1 } as RequestInit & { timeoutMs?: number });
        } catch {
          // Still coming back; the next pause is longer, and the last failure is thrown below.
        }
      }
    }

    // The status rides along, so a caller can tell a service that is not answering (a 5xx: dev-api,
    // or external-services-api behind it) from one that said no (Jira refusing a token is a 4xx); and,
    // since C4a, whether a failure through ui-aggregator-api was dev-api's own answer.
    // Since P1.3 the aggregator marks a passed-through answer of dev-api's in a header rather than its body.
    const answeredBy = data?.[UI_AGG_ANSWERED_BY] || resp.headers.get(UI_AGG_ANSWERED_HEADER);
    const fields = data?.fields && typeof data.fields === 'object' ? { fields: data.fields } : {};
    // A restart held for running replies (CC-5): when it goes, kept for the page to say in its own words (updateWords).
    const held = data?.notYet ? { notYet: data.notYet, busy: data.busy ?? null, until: data.until, retryAfter: data.retryAfter } : {};
    const message = resp.status === 401 && data?.unproven ? UNPROVEN_MESSAGE : data.message || data.error || `HTTP ${ resp.status }`;

    // Multi-user R2: a person's route before Finish answers 409 with the form of Finish it waits on (route-guard.mjs).
    const finish = { ...(typeof data?.finish === 'string' ? { finish: data.finish } : {}), ...held };

    throw Object.assign(new Error(message), { status: resp.status, ...finish, ...fields, ...(answeredBy ? { [UI_AGG_ANSWERED_BY]: answeredBy } : {}) });
  }

  return data;
}

/**
 * The identities the terminals run as, and the one thing they share.
 *
 * Two ServiceAccounts, deliberately, rather than one that can do everything:
 *
 *   - the global terminal is the product's own tooling. It genuinely needs to see the cluster:
 *     list workspaces, read their pods and logs, and get a shell inside one. It is bound to a
 *     ClusterRole scoped to exactly that and no further, so it is refused secrets, nodes and
 *     RBAC itself.
 *   - a workspace pod runs whatever a template or a person put in it, which is not the product's
 *     code and should not carry the product's rights. It gets its own namespace and nothing
 *     else.
 *
 * The temptation is one cluster-admin token mounted everywhere, because it is one object and it
 * always works. It is also the kind of thing that is only ever noticed later, from the outside.
 *
 * What both sides do share is the claude login, as one Secret in a namespace of this product's
 * own. Each side reaches it through a RoleBinding naming that one Secret by name, rather than by
 * the extension copying the Secret into every workspace: a copy goes stale the moment the token
 * refreshes, and a stale copy of a credential is worse than no copy, because nothing looks
 * wrong until it stops working.
 */
export const DEV_SYSTEM_NAMESPACE = 'dev-system';

/**
 * The Accept that has the apiserver answer a list with each object's metadata alone (names, labels), never its data.
 * For a page that needs to know which Secrets exist and not what is in them (multi-user P1.13, spec S22).
 */
export const K8S_METADATA_ONLY = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';

/**
 * dev-api on a cluster, by the apiserver's service proxy. Every cluster a workspace is on runs one, and
 * a workspace's own files are served by its cluster's (workspaceMediaBase).
 */
export function devApiOn(cluster: string): string {
  return `${ clusterBase(cluster) }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }${ PROXIED_API }`;
}

/**
 * dev-api on the local cluster, where dev-system and everything of the person's is: the one base URL
 * every page module reaches it by. Ten modules each built their own copy until step 21 of the
 * data-model refactor, one of them from a cluster constant of its own. Defined after
 * DEV_SYSTEM_NAMESPACE, which it reads as this module loads.
 */
export const DEV_API = devApiOn(DEFAULT_CLUSTER);
export const CREDENTIALS_SECRET = 'claude-credentials';

/**
 * The shared GitHub browser's CDP endpoint, in cluster.
 *
 * One Chromium (the `github-browser` this extension creates in dev-system, ensureGithubBrowser)
 * carries the github.com login a person signed in once, and it is the only thing here that can
 * upload to `user-attachments`. This is the LOCAL-cluster address: local workspaces and dev-api
 * (which does the upload, from a pod with the files mounted) use it directly. A downstream
 * workspace cannot resolve it - the agent pod tunnels the browser into that pod's localhost:9223
 * over the same exec channel dev-shell uses, and its env gets that instead (see the env writers).
 */
export const GITHUB_BROWSER_CDP = 'http://github-browser.dev-system.svc.cluster.local:9222';

export const GITHUB_BROWSER_NAME = 'github-browser';
// Pinned by digest (P2's R18): two installs of one Dev version pull the same browser. It was `:latest`, which
// linuxserver rebuild often, so two clusters set up a day apart ran different Chromiums. The digest is the multi-arch
// index (amd64 and arm64) that `latest` named on 2026-11-28. A cluster that already has the Deployment keeps the
// image it has: ensure() only creates.
export const GITHUB_BROWSER_IMAGE = 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4c3ff93ae0440c5b5d22ff5ae0a3c2898e292cf4d0bcd1ef9088e';
export const GLOBAL_SERVICE_ACCOUNT = 'dev-global-terminal';


/**
 * base64 of the UTF-8 bytes, which is what a Kubernetes Secret holds.
 *
 * `btoa` is defined over Latin-1 and throws a DOMException on anything outside it, so a pasted
 * token or a password with one non-Latin1 character in it would take the whole Save with it, and
 * the error it throws says nothing about which field caused it.
 */
function encodeSecret(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

function decodeSecret(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));

  return new TextDecoder().decode(bytes);
}

// The GitHub token is not read by any page but Settings since step B4b of the data-model refactor:
// every GitHub read and write is dev-api's, made by external-services-api, which holds the token.
// Settings reads it to show it (secretValue); tests/refactor-stepB4b.test.mjs fails on a read anywhere
// else. Since C4b nothing else does: the migration that read the old `github-token` Secret is gone.

/** What the shared claude login is, without the tokens: enough to say whose it is. */
export interface ClaudeIdentity {
  subscriptionType: string;
  expiresAt: number;
  scopes: string[];
}

/**
 * The one Secret this extension keeps, per user.
 *
 * Named and labelled with the owning Rancher user, following the secret sets in the
 * barn extension (listSecretSets and friends), which already solved this: the principal
 * comes from /v3/users?me=true, is sanitised to something a Kubernetes name accepts, and goes in
 * the name and in a label. Per-user costs the same to write as shared and cannot be retrofitted
 * without migrating whatever a shared one has accumulated, so it is per-user from the start,
 * with one user in this cluster today.
 *
 * Keys are flat and carry their own scope: `GH_TOKEN` is global, `rancher.FIGMA_API_KEY`
 * belongs to the rancher template. One Secret holds both without a nested format to parse.
 */
const SECRET_KIND_LABEL = 'dev.rancher.io/kind';
const SECRET_OWNER_LABEL = 'dev.rancher.io/owner';

let secretOwner = '';
let currentUserIdCache = '';
/**
 * The name the page gave the person before multi-user phase 2, when it differs from `secretOwner`: their first
 * principal's, `github-user---<n>` for someone who signed in with GitHub. Their store and preferences can still be
 * under it until Finish copies them (P2.3), so personDocOwner looks there second. '' for everyone else.
 */
let legacyOwner = '';

/**
 * A principal id, as something a Secret can actually be named after: the rule is
 * ui-aggregator-api/owner-name.mjs's, since C4b, so the page and ui-aggregator-api (which writes a
 * person's store only for the person whose principal names it) cannot come to disagree about it.
 */
const sanitiseOwner = uiAggOwnerName;

/**
 * The read of who is asking while it is out, shared by everybody who asks meanwhile: a page load asked
 * fourteen times at once before the first answer came back (2026-11-27), and each was its own request.
 */
let secretOwnerReading: Promise<string> | null = null;

/**
 * Who is asking, from Rancher's own answer, cached for the life of the page; an empty answer is read again next time.
 *
 * Always `local---<user id>` (multi-user I2), the name dev-api and the aggregator give the same person, since every
 * Rancher user has that local principal whichever provider they signed in with. It was the first principal's until
 * phase 2, which for someone who signed in with GitHub is not the local one.
 */
export async function currentOwner(): Promise<string> {
  if (secretOwner) {
    return secretOwner;
  }

  secretOwnerReading ||= devFetch('/v3/users?me=true').catch(() => null).then((me) => {
    const user = me?.data?.[0];
    const first = user?.principalIds?.[0] ? sanitiseOwner(user.principalIds[0]) : '';

    currentUserIdCache = String(user?.id || '');
    secretOwner = user?.id ? sanitiseOwner(`local://${ user.id }`) : '';
    legacyOwner = first !== secretOwner ? first : '';

    return secretOwner;
  }).finally(() => {
    secretOwnerReading = null;
  });

  return secretOwnerReading;
}

/** The logged-in Rancher user's id (`u-...` / `user-...`), cached alongside currentOwner(). */
export async function currentUserId(): Promise<string> {
  if (!currentUserIdCache) {
    await currentOwner();
  }

  return currentUserIdCache;
}

/** Which of a person's documents personDocOwner has looked for, by `<kind>/<prefix>`, once per page. */
const docOwners = new Map<string, Promise<string>>();

/**
 * The owner name the person's own document in dev-system is under: `secrets` and `dev-secrets-` for their store,
 * `configmaps` and `dev-prefs-` for their preferences. The canonical name, or for someone with a legacy name (above)
 * that one while only it exists, so nothing they saved before phase 2 goes missing until Finish copies it (P2.1). A
 * local user makes no read for it. Each answer that is the legacy name is counted as `borrowed:legacyPlace <prefix>`
 * in `window.__devCalls`, the page's half of the services' `borrowed`, which R2 needs at zero.
 */
async function personDocOwner(kind: 'secrets' | 'configmaps', prefix: string): Promise<string> {
  const owner = await currentOwner();
  const legacy = legacyOwner;
  const key = `${ kind }/${ prefix }`;

  if (!owner || !legacy) {
    return owner;
  }
  if (!docOwners.has(key)) {
    const has = (name: string) => devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/${ kind }/${ DEV_SYSTEM_NAMESPACE }/${ prefix }${ name }`)
      .then(() => true, (e: Json) => (e?.status === 404 ? false : Promise.reject(e)));

    docOwners.set(key, (async() => {
      try {
        return (await has(owner) || !await has(legacy)) ? owner : legacy;
      } catch {
        // Only a 404 says a document is not there. Any other failure decides nothing, so the next ask looks again.
        docOwners.delete(key);

        return owner;
      }
    })());
  }
  const chosen = await (docOwners.get(key) as Promise<string>);

  if (chosen !== owner) {
    countPageCall(`borrowed:legacyPlace ${ prefix }`);
  }

  return chosen;
}

/**
 * The last read of the store, briefly, so one page load does not fetch it once per GitHub call.
 *
 * Measured on a cold page load: the same Secret fetched nine times, because `githubToken()` goes
 * through `secretValue` and nothing between them remembered anything.
 *
 * The promise is shared, not the value, so calls that arrive together make one request. Short,
 * because a token the person has just pasted into Settings has to work on the next call - and
 * `saveSecrets` forgets it outright, so the window only matters for a change made somewhere else.
 *
 * An empty store is never remembered: the read below swallows its own failure and answers `{}`,
 * so a Rancher that blinked would otherwise pin "no token is set" for the whole window - which is
 * the one wrong answer here that looks like a finished setup rather than a fault. That is the
 * `keep` rule in source-cache.mjs.
 */
// The cast is because source-cache.mjs is JavaScript: TypeScript reads the option's default,
// `keep = () => true`, as the option's type, so a predicate is not assignable to it. The same
// reason chat-conversation.ts casts chat-state.mjs's arguments.
const secretStore = source(() => readSecretStoreNow(), {
  name: 'secret-store',
  ttl:  30_000,
  keep: (got: Record<string, string>) => !!Object.keys(got).length,
} as any) as (() => Promise<Record<string, string>>) & { forget: () => void }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** GET /me's answer (multi-user P2.2): who the person is to dev-api, where their documents are, and whether Finish is done. */
export interface MeRecord {
  owner: string;
  userId: string;
  name: string;
  /** The agent pod their conversations run in; '' for someone without an agent of their own. */
  agentPod: string;
  /** The kinds already in their own namespace: `secrets`, `prefs`, `docs`, `automations`. */
  moved: string[];
  /** Whose the agent is, for someone without their own; '' when no record names one. */
  agentFor?: string;
  /** Someone else's Finish adopted this person. */
  finishedBy?: { owner: string; name: string; setup: boolean };
  /** Finish is not done, and this person waits on it: `setup` when there is nothing to adopt. */
  finish?: 'needed' | 'setup';
}

/**
 * GET /me as this page last read it. `known` once dev-api has answered, or said it has no such route (a dev-api from
 * before phase 2) or that this caller is nobody's: `record` is null for both, and every reader takes today's places.
 * `finish` is the form of Finish R2's 409 named (route-guard.mjs's body), '' once a record or a refusal answers: since
 * R2 it is the only place a person who is not an administrator learns it, as /system/health answers only those.
 */
export const meNow = reactive<{ record: MeRecord | null; known: boolean; finish: string }>({ record: null, known: false, finish: '' });
/** The status GET /me last answered: 200, the refusal's, or 0 for no answer (a page that is not an administrator's probe). */
let meStatus = 0;

export function lastMeStatus(): number {
  return meStatus;
}
let meReading: Promise<MeRecord | null> | null = null;

/**
 * GET /me, read once per page and again with `force` (when Finish is done, or the gate looks again). A failure that is
 * not an answer (a 5xx, a timeout, R2's 409 before Finish) keeps what was known, and is asked again next time.
 */
export async function readMe(force = false): Promise<MeRecord | null> {
  if (meNow.known && !force) {
    return meNow.record;
  }
  meReading ||= devFetch(`${ DEV_API }/me`, { timeoutMs: 8_000 }).then((me: Json) => {
    meStatus = 200;
    meNow.record = me && typeof me === 'object' && me.owner ? me as MeRecord : null;
    meNow.known = true;
    meNow.finish = '';

    return meNow.record;
  }, (e: Json) => {
    meStatus = Number(e?.status) || 0;
    if (e?.status === 404 || e?.status === 403) {
      meNow.record = null;
      meNow.known = true;
      meNow.finish = '';
    }
    if (e?.status === 409 && (e.finish === 'needed' || e.finish === 'setup')) {
      meNow.finish = e.finish;
    }

    return meNow.record;
  }).finally(() => {
    meReading = null;
  });

  return meReading;
}

/** What a read of the person's own documents says before Finish moved them (design B2's words, multi-user R2). */
export const NOT_MOVED_YET = 'Workbench\'s update isn\'t finished, so it shows nobody\'s work yet. An administrator finishes it on any Workbench page.';

/** The error a read of a kind Finish has not moved answers: 409, as dev-api's person routes answer before Finish. */
export function notMovedYet(): Error {
  return Object.assign(new Error(NOT_MOVED_YET), { status: 409 });
}

/**
 * Where the person's store (`secrets`) or preferences (`prefs`) are read: their own namespace, once GET /me's `moved`
 * names the kind. `owner` is the name dev-api's routes take for it. Since multi-user R2 there is no other place: before
 * Finish moved the kind this answers 409 (notMovedYet), and the setup gate's `finish` view is what the person sees.
 */
export async function personDocPlace(kind: 'secrets' | 'prefs'): Promise<{ owner: string; namespace: string; name: string }> {
  const owner = await currentOwner();
  const namespace = meRecordPlace(await readMe(), owner, kind);

  if (!namespace) {
    throw notMovedYet();
  }

  return { owner, namespace, name: kind };
}

/**
 * A write to one of the person's own copies (P2.13): `send` is given `/me<path>`, and the route it had before phase 2
 * only when dev-api answers that it has no such route (a 404 or 405 from an older dev-api).
 */
export async function viaMe<T>(path: string, send: (path: string) => Promise<T>): Promise<T> {
  try {
    return await send(`/me${ path }`);
  } catch (e: Json) {
    if (e?.status !== 404 && e?.status !== 405) {
      throw e;
    }

    return send(path);
  }
}

/** Forget the cached store. Called after a write, and exported for a caller that knows better. */
export function forgetSecretStore(): void {
  secretStore.forget();
}

/** The store as it is, or an empty one. Values included, since the caller is the browser. */
export async function readSecretStore(): Promise<Record<string, string>> {
  return secretStore();
}

async function readSecretStoreNow(): Promise<Record<string, string>> {
  const { namespace, name } = await personDocPlace('secrets');
  // Always the local cluster, never BASE: the store is one per-user Secret on this Rancher's own
  // cluster, not a per-workspace thing. BASE follows whatever workspace was last opened, so a page
  // read after a downstream workspace would look for the token on that cluster and find none - the
  // "No GitHub token" that a refresh (which resets BASE to local) then cleared. See saveSecrets.
  // No store (404) is an empty one; any other failure is too, for this read, and is noted, never kept (the keep rule above).
  const secret = await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/secrets/${ namespace }/${ name }`).catch((e: Json) => {
    if (e?.status !== 404) {
      note('secret-store', `The store could not be read: ${ e?.status || e?.message || e }`);
    }

    return null;
  });
  const out: Record<string, string> = {};

  for (const [key, value] of Object.entries(secret?.data || {})) {
    out[key] = value ? decodeSecret(value as string) : '';
  }

  return out;
}

/**
 * Which keys are set, and nothing else.
 *
 * This is what Settings and the sidecar cards ask, because neither of them has any business
 * with the value: a stored secret is never rendered back, only replaced or cleared.
 */
export async function setSecretKeys(): Promise<string[]> {
  const store = await readSecretStore();

  return Object.entries(store).filter(([, value]) => !!value).map(([key]) => key);
}

/** One value, for the browser to use at the point of use. Never rendered, never logged. */
export async function secretValue(key: string): Promise<string> {
  return (await readSecretStore())[key] || '';
}

/**
 * Write only the keys that changed.
 *
 * A key whose field was left alone is not in `changes` and is not touched, which is what stops
 * opening Settings and saving from blanking a value nobody could see. A key set to '' is a
 * deliberate clear.
 *
 * Answers the cluster's release Secrets that held the GitHub token this one replaced, each `{ name, updated }`.
 */
export async function saveSecrets(changes: Record<string, string>): Promise<{ name: string; updated: boolean }[]> {
  if (!Object.keys(changes).length) {
    return [];
  }

  // Whatever is cached is now wrong, and the next read of it would be a token the person has just
  // replaced. Cleared before the write as well as after, so a read that races it still misses.
  forgetSecretStore();

  /*
   * Since multi-user phase 2, dev-api's PATCH /me/secrets (through the aggregator, as the person): it writes where the
   * store is read, theirs once Finish moved it, and answers the key names it changed and never a value, so nothing of
   * the answer is kept. `null` clears a key. Through Steve as before phase 2 (saveSecretsViaSteve) only when dev-api
   * answers that it has no such route. The aggregator's road for the store went in multi-user P3.5.
   */
  try {
    const saved = await devFetch(`${ DEV_API }/me/secrets`, {
      method: 'PATCH', body: JSON.stringify({ data: Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value === '' ? null : value])) }),
    });

    forgetSecretStore();

    return saved?.copies || [];
  } catch (e: Json) {
    if (e?.status !== 404 && e?.status !== 405) {
      forgetSecretStore();
      throw e;
    }
  }
  await saveSecretsViaSteve(changes);

  // Again, because a read that started during the write above would have cached what it replaced.
  forgetSecretStore();

  return [];
}

/**
 * The store written through Steve, as before C4b: read, merge the keys that changed, replace or create. The local
 * cluster, never BASE: the store is one per-user Secret on this Rancher's own cluster, and writing it wherever BASE
 * happened to point would strand it.
 */
async function saveSecretsViaSteve(changes: Record<string, string>): Promise<void> {
  const owner = await personDocOwner('secrets', 'dev-secrets-');
  const name = `dev-secrets-${ owner }`;
  resetUiAggRetries();
  const base = clusterBase(DEFAULT_CLUSTER);
  const url = `${ base }/v1/secrets/${ DEV_SYSTEM_NAMESPACE }/${ name }`;
  const existing = await devFetch(url).catch(() => null);
  const data: Record<string, string> = { ...(existing?.data || {}) };

  for (const [key, value] of Object.entries(changes)) {
    if (value === '') {
      delete data[key];
    } else {
      data[key] = encodeSecret(value);
    }
  }

  const body = {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'Opaque',
    metadata:   {
      namespace: DEV_SYSTEM_NAMESPACE,
      name,
      // The name it is under, as the aggregator's writer labels it: `owners` (P2.3) makes a legacy one canonical.
      labels:    { [SECRET_KIND_LABEL]: 'secrets', [SECRET_OWNER_LABEL]: owner },
    },
    data,
  };

  if (existing) {
    await devFetch(url, { method: 'PUT', body: JSON.stringify({ ...existing, data: body.data, metadata: { ...existing.metadata, labels: body.metadata.labels } }) });
  } else {
    await devFetch(`${ base }/v1/secrets`, { method: 'POST', body: JSON.stringify(body) });
  }
}

/**
 * What an Installation whose values hold a credential carries when it is made (multi-user P1.7, spec S14): the
 * annotation naming the Secret those values live in, `dev-values-<name>` in dev-system. What renders it takes them
 * from there, and holds the render back until the Secret is written (writeInstanceValues), so make the
 * Installation with this, then write its values.
 */
export function instanceValuesAnnotation(name: string): Record<string, string> {
  return { [UI_AGG_VALUES_ANNOTATION]: `${ UI_AGG_VALUES_PREFIX }${ name }` };
}

/**
 * An Installation's values that hold a credential (`sourceToken`, `adminPassword`, `agentToken`,
 * `githubClientSecret`, `cloudCredentials`), written whole into the Secret it names, never into its
 * spec.values, which anyone who may read Installations reads (multi-user P1.7, spec S14). Through ui-aggregator-api as the person, which writes
 * only that Secret, only for an Installation this product made that names it, and owned by it so it goes with
 * it; through Steve, the same Secret, only while the aggregator is not there to ask.
 */
export async function writeInstanceValues(name: string, values: Record<string, string>): Promise<void> {
  const data = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, encodeSecret(value)]));

  await uiAggKubeWriteOr({
    action:        `update ${ UI_AGG_INSTALLATION_VALUES }`,
    name,
    viaAggregator: () => devFetch(`${ clusterBase('local') }${ uiAggKubePath(UI_AGG_INSTALLATION_VALUES, { namespace: DEV_SYSTEM_NAMESPACE, name }) }`, {
      method: 'PUT', body: JSON.stringify({ data }),
    }),
    viaSteve: () => writeInstanceValuesViaSteve(name, data),
    note:     notePageWrite,
  });
}

/** The values Secret written through Steve, as the aggregator writes it: owned by the Installation, its owner label. */
async function writeInstanceValuesViaSteve(name: string, data: Record<string, string>): Promise<void> {
  const base = clusterBase('local');
  const instance = await devFetch(`${ base }/v1/${ APP_INSTANCE }s/${ name }`);
  const secret = `${ UI_AGG_VALUES_PREFIX }${ name }`;
  const owner = instance?.metadata?.labels?.[SECRET_OWNER_LABEL];
  const url = `${ base }/v1/secrets/${ DEV_SYSTEM_NAMESPACE }/${ secret }`;
  const existing = await devFetch(url).catch(() => null);
  const metadata = {
    ...(existing?.metadata || {}),
    namespace:       DEV_SYSTEM_NAMESPACE,
    name:            secret,
    labels:          { [SECRET_KIND_LABEL]: 'values', ...(owner ? { [SECRET_OWNER_LABEL]: owner } : {}) },
    ownerReferences: [{
      apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name, uid: instance?.metadata?.uid,
    }],
  };
  const body = {
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata, data,
  };

  if (existing) {
    await devFetch(url, { method: 'PUT', body: JSON.stringify(body) });
  } else {
    await devFetch(`${ base }/v1/secrets`, { method: 'POST', body: JSON.stringify(body) });
  }
}


/**
 * Where a workspace's own server is served, on Rancher's origin.
 *
 * The Kubernetes apiserver's service proxy, which is the same door the dev server this
 * dashboard is served through comes out of. Root-relative on purpose: the browser resolves it
 * against whatever host Rancher is on, so nothing here ever learns or hardcodes a hostname,
 * and the URL works for anyone whose Rancher session can reach the namespace.
 *
 * `http:` is the scheme the proxy should speak to the Service in, not part of its name.
 */
export function workspaceProxyUrl(name: string, port: number, scheme = 'http'): string {
  const namespace = workspaceNamespace(name);

  return `${ BASE }/api/v1/namespaces/${ namespace }/services/${ scheme }:${ namespace }:${ port }/proxy/`;
}

/**
 * The shared GitHub browser's web UI: the KasmVNC desktop on the `github-browser` service in
 * dev-system, framed through the apiserver's service proxy the same way a workspace's own browser
 * is. This is the one browser with a GitHub login; opening it here is how a person signs it in,
 * after which every agent's media upload goes through it (see GITHUB_BROWSER_CDP, ensureGithubBrowser).
 * Pinned to the local cluster: the browser only ever runs there, wherever a workspace was last opened.
 */
export function globalBrowserUrl(): string {
  return `${ clusterBase(DEFAULT_CLUSTER) }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/services/http:${ GITHUB_BROWSER_NAME }:3000/proxy/`;
}

/**
 * The dev-api endpoints that list and serve a workspace's media (its agent's videos and
 * screenshots), reached through the apiserver's service proxy - the dev-api is in-cluster, so the
 * browser reaches it the same way it reaches the workspace and the shared browser. The list is
 * JSON; each file's URL is used directly as a `<video>`/`<img>` src. The dev-api of the cluster the
 * page is pointed at (the workspace's), not DEV_API: the tree is on that cluster's node.
 */
function workspaceMediaBase(name: string): string {
  /*
   * `set:<name>` is a kept set - the artifacts of a workspace that has been deleted - and it is
   * served by the same route under a `set/` segment. Handled here rather than in each caller so
   * that everything already built on these URLs works on a set unchanged: the listing, the
   * per-directory paging, the file fetch and therefore WorkspaceArtifacts itself.
   *
   * A segment rather than a colon in the name, because `encodeURIComponent` escapes a colon and
   * `url.pathname` does not decode it, so the route would never match. See workspaceArtifactsRoot.
   */
  const kept = /^set:(.+)$/.exec(name);
  const path = kept ? `set/${ encodeURIComponent(kept[1]) }` : encodeURIComponent(name);

  // Each file's URL is a src the browser loads by itself; another cluster's dev-api has no aggregator in front of it here.
  return devApiLoadUrl(`${ devApiOn(currentCluster) }/workspace/${ path }/media`);
}

export function workspaceMediaListUrl(name: string): string {
  return workspaceMediaBase(name);
}

export function workspaceMediaFileUrl(name: string, relPath: string): string {
  return `${ workspaceMediaBase(name) }/file?path=${ encodeURIComponent(relPath) }`;
}

/**
 * WebSocket URL for running a command in a pod, on a TTY.
 *
 * This is the Kubernetes exec subresource, the same one the dashboard's own container shell
 * uses, so it carries the browser's Rancher session and needs nothing else to authenticate.
 * The protocol is `base64.channel.k8s.io`: every frame is a channel digit (0 stdin, 1 stdout,
 * 2 stderr, 3 error, 4 resize) followed by base64.
 */
function podExecUrl(namespace: string, pod: string, container: string, command: string[], tty = true, base = BASE): string {
  const origin = window.location.origin.replace(/^http/, 'ws');
  const params = new URLSearchParams({
    container,
    stdin:  tty ? '1' : '0',
    stdout: '1',
    stderr: '1',
    tty:    tty ? '1' : '0',
  });

  // Repeated, not comma-joined: this is argv.
  for (const arg of command) {
    params.append('command', arg);
  }

  return `${ origin }${ base }/api/v1/namespaces/${ namespace }/pods/${ pod }/exec?${ params }`;
}

/**
 * How long one exec may stay quiet before its caller gets whatever arrived.
 *
 * The same two minutes `podExecResult` in pod.ts has always used, deliberately rather than a
 * number of this function's own: the hang this guards against never settles, so the deadline
 * only decides how long a *working* exec may take, and the reads here are the slow kind - a
 * `node -e` over a whole conversation transcript. Picking something tighter would trade a rare
 * hang for a common truncated answer.
 */
const EXEC_WAIT_MS = 120000;

/**
 * Run one command in a pod and wait for it to finish, with nobody watching the output.
 *
 * The same exec subresource the terminals use, without the TTY and without a component around
 * it: what this is for is the housekeeping a terminal cannot do for itself, which today is
 * killing the tmux session behind a conversation that has been deleted.
 *
 * It resolves rather than rejects on failure. Every caller is tidying up after something the
 * person has already done, and there is nothing useful to say to them about a pod that has gone
 * away in the meantime — the session went with it.
 *
 * It always settles. See the timer below for why that had to be said out loud.
 */
export function podExecOnce(namespace: string, pod: string, container: string, command: string[], base = BASE, waitMs = EXEC_WAIT_MS): Promise<string> {
  return podExecDetail(namespace, pod, container, command, base, waitMs).then((r) => r.out);
}

/**
 * The same exec, with the reason it produced nothing.
 *
 * `podExecOnce` answers with stdout alone, and its note above says why: every caller it was
 * written for is tidying up after something the person has already done. That stopped being
 * true when writes started going through it. A write's caller checks the script's own marker,
 * and when the exec never ran there is no marker - and no reason either, because the
 * apiserver's status arrives on channel 3 and was dropped with the rest. That is the whole of
 * "The workspace's environment could not be written:" with nothing after the colon: the one
 * function in the chain that knew what went wrong threw it away.
 *
 * `status` is that reason, empty when the command ran. Still resolving rather than rejecting,
 * so the tidy-up callers are unchanged.
 */
export function podExecDetail(
  namespace: string, pod: string, container: string, command: string[], base = BASE, waitMs = EXEC_WAIT_MS,
): Promise<{ out: string; status: string }> {
  return new Promise((resolve) => {
    let out = '';
    let status = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    // The frames carry bytes, and `atob` hands them back one character each - which is latin1,
    // so every em dash and accented letter in a command's output arrived as mojibake. Decoded
    // as UTF-8 instead, and streamed, since a character can straddle two frames.
    const decoder = new TextDecoder('utf-8');

    try {
      const socket = new WebSocket(podExecUrl(namespace, pod, container, command, false, base), 'base64.channel.k8s.io');

      // Every frame is a channel digit then base64. 1 is stdout, which is the only one a caller
      // has asked about so far; 2 is stderr and 3 is the apiserver's own status, and a command
      // that writes to either has nothing to say to a caller that only wanted its output.
      socket.onmessage = (event) => {
        const frame = String(event.data || '');

        if (frame.startsWith('1')) {
          try {
            const binary = atob(frame.slice(1));
            const bytes = new Uint8Array(binary.length);

            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            out += decoder.decode(bytes, { stream: true });
          } catch { /* a frame that is not base64 is not output */ }
        } else if (frame.startsWith('2') || frame.startsWith('3')) {
          /*
           * Channel 2 is stderr and 3 is the apiserver's own status, and between them they hold
           * every reason an exec produces nothing: a pod that went away, a `pods/exec` the
           * caller may not use, a container that is not there, a command that exited non-zero.
           * Kept for `podExecDetail`; `podExecOnce` still answers with stdout and nothing else.
           */
          try {
            const text = new TextDecoder().decode(Uint8Array.from(atob(frame.slice(1)), (c) => c.charCodeAt(0)));
            const said = frame.startsWith('3') ? (JSON.parse(text).status === 'Success' ? '' : JSON.parse(text).message || '') : text;

            status = [status, String(said || '').trim()].filter(Boolean).join(' ');
          } catch { /* not JSON, or not base64: nothing to add */ }
        }
      };

      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ out: out + decoder.decode(), status });
      };

      /*
       * A floor under a socket that was upgraded and then went quiet.
       *
       * This resolved only from `onclose` and `onerror`, and an exec the apiserver accepted for a
       * pod that is going away produces neither: the promise never settles. Nothing here rejects,
       * so a caller that awaited it waited for the rest of the session - and because the agent's
       * sessions and transcripts are read through this (see conversations.ts), one such exec is
       * enough to leave a card reading forever with no failed request to show for it.
       *
       * Settled before the close, because closing a socket in that state does not reliably fire
       * `onclose` either. Whatever output did arrive is returned: these are `ls` and `cat`, and a
       * partial listing is worth more to every caller than a promise that never answers.
       */
      timer = setTimeout(() => {
        status = status || `no answer from the pod in ${ Math.round(waitMs / 1000) }s`;
        forgetPod(namespace, pod);
        done();
        try {
          socket.close();
        } catch { /* already gone, which is the case this exists for */ }
      }, waitMs);

      socket.onclose = done;
      socket.onerror = () => {
        status = status || 'the connection to the pod failed';
        // The pod may have been replaced: the next lookup asks again rather than trusting the name.
        forgetPod(namespace, pod);
        done();
      };
    } catch (e: any) {
      forgetPod(namespace, pod);
      resolve({ out, status: e?.message || 'the pod could not be reached' });
    }
  });
}

// ---------------------------------------------------------------------------
// Cloud credentials, and which of them a newly provisioned Rancher instance gets a copy of.
//
// The credentials themselves are Rancher's own - the ones in Cluster Management > Cloud
// Credentials, stored as Secrets in cattle-global-data. This does not re-enter or duplicate
// them; it only marks which should be copied into an instance when it is provisioned, and the
// mark is an annotation on the credential's own Secret. So the choice is shared (not per person,
// unlike prefs), travels with the credential, and disappears if the credential is deleted.
//
// A provisioned instance receives the chosen credentials through the rancher apps'
// `65-cloud-credentials.yaml` template, which renders the `cloudCredentials` value that
// createRancherInstance fills from `cloudCredentialsManifest()` below.

const CLOUD_CRED_NS = 'cattle-global-data';
const PROPAGATE_ANNOTATION = 'dev.rancher.io/propagate-to-instances';

export interface CloudCredential {
  id: string;
  name: string;
  driver: string;
  propagate: boolean;
}

/** The driver a credential is for, from the config Rancher lists it with (`amazonec2credentialConfig`). */
function credentialDriver(credential: Json): string {
  const key = Object.keys(credential || {}).find((k) => k.endsWith('credentialConfig')) || '';
  const raw = key.slice(0, -'credentialConfig'.length) || String(credential?.annotations?.['provisioning.cattle.io/driver'] || '');

  return ({ amazonec2: 'aws' } as Record<string, string>)[raw] || raw || 'unknown';
}

/**
 * The managing Rancher's cloud credentials this person may see, always from the local cluster: Rancher's
 * own list (`/v3/cloudcredentials`), which answers each one's name, driver and annotations and never a
 * secret field. Until multi-user P1.13 (spec S22) this listed every Secret in cattle-global-data through
 * Steve, data and all: other people's credentials, and the cluster's own secrets beside them.
 */
async function cloudCredentials(): Promise<CloudCredential[]> {
  const [list, me] = await Promise.all([
    devFetch('/v3/cloudcredentials?limit=-1').catch(() => null),
    currentUserId().catch(() => ''),
  ]);

  if (!me) {
    return [];
  }

  // A Norman id is `<namespace>:<Secret name>`. Only cattle-global-data's and only the caller's own
  // (field.cattle.io/creatorId === current user id, F35.1 / F24.2).
  return ((list?.data || []) as Json[])
    .map((credential) => ({ credential, at: String(credential?.id || '').split(':') }))
    .filter(({ credential, at: [namespace, name] }) => namespace === CLOUD_CRED_NS && !!name && (credential?.annotations?.['field.cattle.io/creatorId'] || credential?.creatorId) === me)
    .map(({ credential, at: [, id] }) => ({
      id,
      name:      String(credential.name || id),
      driver:    credentialDriver(credential),
      propagate: credential.annotations?.[PROPAGATE_ANNOTATION] === 'true',
    }));
}

/** Every cloud credential the managing Rancher has for this person, with whether it propagates to new instances. */
export async function listCloudCredentials(): Promise<CloudCredential[]> {
  return (await cloudCredentials()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Turn on or off whether one credential is copied into newly provisioned instances.
 *
 * Since C4b through ui-aggregator-api, as the person: `cloudcredentials/<id>/propagate`, which the
 * aggregator makes into a merge patch of the one annotation on Rancher's Secret, so the page no longer
 * sends the credential's data back to change it. Through Steve as before only while the aggregator is
 * not there to ask; a 403 is shown, and a credential that is gone is the apiserver's 404, shown too.
 */
export async function setCloudCredentialPropagate(id: string, on: boolean): Promise<void> {
  await uiAggKubeWriteOr({
    action:        `patch ${ UI_AGG_CLOUD_CREDENTIALS }/${ UI_AGG_PROPAGATE }`,
    name:          id,
    viaAggregator: () => devFetch(`${ clusterBase('local') }${ uiAggKubePath(UI_AGG_CLOUD_CREDENTIALS, { namespace: UI_AGG_CLOUD_NAMESPACE, name: id, sub: UI_AGG_PROPAGATE }) }`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, body: JSON.stringify({ spec: { propagate: on } }),
    }),
    viaSteve: () => setCloudCredentialPropagateViaSteve(id, on),
    note:     notePageWrite,
  });
}

/** The annotation written through Steve, as before C4b: the whole Secret read and put back with it. */
async function setCloudCredentialPropagateViaSteve(id: string, on: boolean): Promise<void> {
  const url = `${ clusterBase('local') }/v1/secrets/${ CLOUD_CRED_NS }/${ id }`;
  const existing = await devFetch(url).catch(() => null);

  if (!existing) {
    throw new Error(`Cloud credential ${ id } is no longer there.`);
  }
  const annotations = { ...(existing.metadata?.annotations || {}) };

  if (on) {
    annotations[PROPAGATE_ANNOTATION] = 'true';
  } else {
    delete annotations[PROPAGATE_ANNOTATION];
  }

  await devFetch(url, {
    method: 'PUT',
    body:   JSON.stringify({ ...existing, metadata: { ...existing.metadata, annotations } }),
  });
}

/**
 * The chosen credentials as the Secret manifests a provisioned instance needs in its own
 * cattle-global-data - the text the rancher apps' `65-cloud-credentials.yaml` renders from the
 * `cloudCredentials` value. Empty string when none are chosen, so the template renders nothing.
 *
 * Each secret is fetched on its own rather than taken from the list, because a list response may
 * omit a Secret's data and the copy needs it. The propagate annotation and Rancher's own
 * bookkeeping annotations are dropped; the credential's name and driver-config data are kept.
 */
export async function cloudCredentialsManifest(): Promise<string> {
  const chosen = (await cloudCredentials()).filter((credential) => credential.propagate).map((credential) => credential.id);

  const docs: string[] = [];

  for (const name of chosen) {
    const secret = await devFetch(`${ clusterBase('local') }/v1/secrets/${ CLOUD_CRED_NS }/${ name }`).catch(() => null);

    if (!secret) {
      continue;
    }
    const anns = Object.entries(secret.metadata?.annotations || {})
      .filter(([key]) => key !== PROPAGATE_ANNOTATION && !key.startsWith('kubectl.kubernetes.io') && !key.startsWith('objectset.rio') && !key.startsWith('meta.helm.sh'))
      .map(([key, value]) => `    ${ key }: ${ JSON.stringify(value) }`)
      .join('\n');
    const data = Object.entries(secret.data || {})
      .map(([key, value]) => `  ${ key }: ${ value }`)
      .join('\n');

    docs.push(`---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: ${ name }\n  namespace: ${ CLOUD_CRED_NS }\n  annotations:\n${ anns }\ntype: Opaque\ndata:\n${ data }`);
  }

  return docs.join('\n');
}


export * from './api-hooks';
export * from './api-members';
export * from './api-workspaces';
export * from './api-bootstrap';
