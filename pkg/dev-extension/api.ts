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
import { CHANNEL } from './channel';
import {
  setInstallStep, noteInstallStateProblem, markInstallStarted, markInstallCompleted, markDevApiReachable, registerInstallRetry, installState, resolveClusterChecked, markNoAccess,
  resolveServicesInstalled,
  markInstallWriting, verifyInstallNow, markFinish, finishOfHealth, markDrawerOnly,
} from './install-state';
import { WORKSPACE_API_FILES } from './workspace-api';
import { EXT_API_SERVER } from './ext-api.generated';
import { extApiObjects, EXT_API_NAME, EXT_API_INSTALLATIONS } from './ext-api-install.mjs';
import {
  uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER, UI_AGG_AGGREGATE_LABEL,
} from './ui-aggregator-install.mjs';
import {
  UI_AGG_NAME, UI_AGG_APISERVICE, UI_AGG_CALLERS, UI_AGG_GROUP, UI_AGG_SERVICE_PORT, UI_AGG_STATE_PATH, UI_AGG_SCALERS, UI_AGG_READERS, UI_AGG_WRITERS, UI_AGG_ANSWERED_BY,
  UI_AGG_KUBE_WRITERS, UI_AGG_CLOUD_CREDENTIALS, UI_AGG_PROPAGATE, UI_AGG_CLOUD_NAMESPACE, UI_AGG_STREAMERS, UI_AGG_GROUP_VERSION,
  UI_AGG_ANSWERED_HEADER, UI_AGG_INSTALLATION_VALUES, UI_AGG_VALUES_ANNOTATION, UI_AGG_VALUES_PREFIX,
} from './ui-aggregator-api/names.mjs';
import {
  NODE_AGENT, NODE_BROWSER, nodeUsersOnPod, nodeUsersMissing,
} from './node-folders.mjs';
import { UI_AGG_SERVER } from './ui-aggregator-api.generated';
import {
  uiAggReadOr, uiAggRegistrarOf, uiAggStatusesOf, UI_AGG_WORKSPACES_PATH, UI_AGG_STATUSES_PATH,
} from './ui-aggregator-read.mjs';
import {
  uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiReadOr, uiAggDevApiPlainUrl, uiAggDevApiLoadUrl, uiAggDevApiResponse, uiAggKubePath, uiAggKubeWriteOr,
} from './ui-aggregator-write.mjs';
import { uiAggGroupReady } from './ui-aggregator-group.mjs';
// A cycle (install-names.ts reads through devFetch), used only inside a function, after both have loaded.
import { whenInstallNamesKnown } from './install-names';
import { uiAggOwnerName } from './ui-aggregator-api/owner-name.mjs';
import {
  countPageCall, notePageRead, notePageWrite, setReleasePinProbe,
} from './page-calls';
import { AGENT_SEED } from './agent-seed.generated';
import { identityOf, identityRow } from './workspace-identity.mjs';
import { browserFallbackDue } from './dev-api/housekeeping.mjs';
import { HOLDER_LEASE_NAME } from './dev-api/holder-lease.mjs';
import { LIVE_PLUGIN_NAMESPACE, LIVE_PLUGIN_RULES } from './live-plugin.mjs';
import { note, log } from './dev-log.mjs';
import {
  RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, releasePinOf, releasePinUnread, releasePinStops, releasePinLine, releasePinHere,
} from './release-pin.mjs';
import { source } from './source-cache.mjs';
import { runningPods, forgetPod } from './pod-memo.mjs';
import { sharedRead } from './read-pacing.mjs';
import {
  DEV_POD_NAMESPACE as POD_NAMESPACE, DEV_POD_SERVED,
  LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER, LABEL_ROLE, workspaceRoot,
  WORKSPACE_PORT_ANNOTATION, WORKSPACE_SCHEME_ANNOTATION, WORKSPACE_TITLE_ANNOTATION, DEFAULT_WORKSPACE_PORT, DEFAULT_WORKSPACE_SCHEME, PREVIEW_ANNOTATION,
  APP_INSTANCE,
} from './config/constants';
import { noteRancherAnswer } from './session-guard';
import { meRecordPlace, meRecordFinishForm } from './me-record.mjs';
import { holdForAdmin } from './admin-hold.mjs';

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
const DEFAULT_CLUSTER = 'local';

let currentCluster = DEFAULT_CLUSTER;
let BASE = clusterBase(DEFAULT_CLUSTER);

export function clusterBase(cluster: string): string {
  return `/k8s/clusters/${ cluster }`;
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

function roomHealth(cluster: Pick<DevCluster, 'memoryFree' | 'memoryTotal' | 'diskFree' | 'diskTotal'>): { health: ClusterHealth; issues: string[] } {
  const issues: string[] = [];
  let health: ClusterHealth = 'ok';
  const look = (free: number, total: number, low: { share: number; floor: number }, what: string) => {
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
    } else if (scarce) {
      health = health === 'error' ? health : 'warn';
      issues.push(`low on ${ what }: ${ readableBytes(free) } free`);
    }
  };

  look(cluster.memoryFree, cluster.memoryTotal, LOW.memory, 'memory');
  look(cluster.diskFree, cluster.diskTotal, LOW.disk, 'disk');

  return { health, issues };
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
const WORKSPACE_FILTER = `filter=metadata.labels[${ LABEL_WORKSPACE }]`;

/**
 * The one container in a workspace's pod. Named here rather than after the template because
 * the terminal has to address it, and a name that varies would make that a lookup.
 */
export const WORKSPACE_CONTAINER = 'workspace';

/** Kubernetes name rules, minus the parts a 63-character workspace name cannot reach. */
const NAME_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const MAX_NAME_LENGTH = 40;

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
type Json = any;
// The Vuex store, for the calls that go through Apps Plus's models. See apps.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Store = any;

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
    const message = resp.status === 401 && data?.unproven ? UNPROVEN_MESSAGE : data.message || data.error || `HTTP ${ resp.status }`;

    // Multi-user R2: a person's route before Finish answers 409 with the form of Finish it waits on (route-guard.mjs).
    const finish = typeof data?.finish === 'string' ? { finish: data.finish } : {};

    throw Object.assign(new Error(message), { status: resp.status, ...finish, ...fields, ...(answeredBy ? { [UI_AGG_ANSWERED_BY]: answeredBy } : {}) });
  }

  return data;
}

/**
 * The namespace a workspace lives in.
 *
 * Still `dev-`, deliberately, through the rename from project to workspace: the prefix says
 * which product owns the namespace, and that product is still Dev.
 */
export function workspaceNamespace(name: string): string {
  return `dev-${ name }`;
}

/**
 * Why a name is not usable, or '' when it is.
 *
 * Checked before the create rather than left to the apiserver: its own message names the
 * generated namespace and quotes the RFC, which tells someone who typed a capital letter very
 * little about what to type instead.
 */
export function workspaceNameError(name: string): string {
  if (!name) {
    return 'A name is required';
  }

  if (name.length > MAX_NAME_LENGTH) {
    return `A name can be at most ${ MAX_NAME_LENGTH } characters`;
  }

  if (!NAME_PATTERN.test(name)) {
    return 'A name can contain only lowercase letters, numbers and dashes, and must start and end with a letter or number';
  }

  return '';
}

/**
 * What a pod is doing, from its own status, or '' when there is nothing worth saying.
 *
 * Only the container's own reasons, not a guess: `waiting.reason` is the apiserver's word for
 * it (ImagePullBackOff, CrashLoopBackOff, ContainerCreating), and a container that is running
 * but not ready is one whose startup probe has not passed yet, which for a workspace that
 * installs on boot is the ordinary case rather than a fault.
 */
function podDetail(pod: Json | undefined): string {
  if (!pod) {
    return '';
  }

  if (pod.metadata?.deletionTimestamp) {
    return 'Terminating';
  }

  const status = pod.status?.containerStatuses?.[0];
  const waiting = status?.state?.waiting;

  if (waiting?.reason) {
    const restarts = status.restartCount ? `, restarted ${ status.restartCount } times` : '';

    return `${ waiting.reason }${ restarts }`;
  }

  if (pod.status?.phase === 'Pending') {
    return 'Waiting to be scheduled';
  }

  if (status?.state?.running && !status.ready) {
    return status.restartCount ? `Starting up, restarted ${ status.restartCount } times` : 'Starting up';
  }

  return '';
}

/**
 * Why a Deployment has no pod at all, in the cluster's own words, or '' when it has one.
 *
 * A pod that never gets created leaves nothing for podDetail to read, so without this the page
 * has only "Starting" to show and shows it forever. The controller records the reason on the
 * Deployment as a ReplicaFailure condition, which is where a missing ServiceAccount, a quota and
 * a rejected pod spec all end up, and its message is the apiserver's own sentence.
 */
function replicaFailure(deployment: Json | undefined): string {
  const condition = (deployment?.status?.conditions || [])
    .find((entry: Json) => entry.type === 'ReplicaFailure' && entry.status === 'True');

  return condition?.message || '';
}

/**
 * Container reasons that are a failure rather than a stage of starting.
 *
 * `ImagePullBackOff` has to be named: an image that cannot be pulled alternates between
 * `ErrImagePull` and `ImagePullBackOff`, so a rule that catches only the first leaves the state
 * oscillating between Error and Starting rather than settling on the truth.
 */
const FAILED_REASONS = [
  'CrashLoopBackOff',
  'ImagePullBackOff',
  'ErrImagePull',
  'InvalidImageName',
  'CreateContainerConfigError',
  'CreateContainerError',
];

function isFailedReason(reason: string): boolean {
  return FAILED_REASONS.some((failed) => reason.includes(failed));
}

function stateOf(namespace: Json, deployment: Json | undefined, pod?: Json): WorkspaceState {
  // A namespace being collected still lists, and its Deployment may outlive it by a moment, so
  // deletion is asked about first or a workspace would read as Running while it goes away.
  if (namespace.metadata?.deletionTimestamp) {
    return 'removing';
  }

  if (!deployment) {
    return 'creating';
  }

  if ((deployment.spec?.replicas ?? 0) === 0) {
    return 'stopped';
  }

  if ((deployment.status?.readyReplicas ?? 0) > 0) {
    return 'running';
  }

  // A Deployment the controller cannot make a pod for is not starting either, and it is the
  // case with nothing to look at: no pod, no logs, no events under a name anyone knows.
  if (!pod && replicaFailure(deployment)) {
    return 'error';
  }

  // A pod that keeps dying is not starting, however long you wait, and a workspace that says
  // Starting through fifty restarts is a workspace nobody looks at the logs of.
  const reason = pod?.status?.containerStatuses?.[0]?.state?.waiting?.reason || '';

  return isFailedReason(reason) ? 'error' : 'starting';
}

/**
 * A workspace, out of the namespace that records it and the Deployment that runs it.
 *
 * One function for both readers, so the list and the detail page cannot come to describe the
 * same workspace differently while fetching it two different ways.
 */
/**
 * A minimal, still-coming-up workspace built from its Installation alone.
 *
 * getWorkspace needs the namespace to answer, which a workspace on a downstream cluster does not
 * do for the first minute - the cluster is provisioning, or the page has not yet been pointed at
 * it. The Installation is a management object that is there from the moment Create is pressed, so
 * a page can show the workspace as `starting` from that, and fill in the rest when the namespace
 * answers, rather than sitting on a "not answering" banner while it comes up. See WorkspaceDetail.
 */
export function workspaceFromInstance(instance: Json): DevWorkspace {
  const labels = instance?.metadata?.labels || {};
  const values = instance?.spec?.values || {};
  const name = labels[LABEL_WORKSPACE] || instance?.metadata?.name || '';

  return {
    name,
    title:     '',
    namespace: instance?.spec?.namespace || `dev-${ name }`,
    cluster:   labels[LABEL_CLUSTER] || activeCluster(),
    app:       labels[LABEL_APP] || '',
    role:      labels[LABEL_ROLE] || '',
    // Which repository this workspace is for; see `repo` on DevWorkspace. The Installation is
    // the only place it is written, so it is the only place it can be read from.
    repo:      String(values.repo || '') || undefined,
    // What it is for, from the Installation's labels (step 17), as dev-api's rows carry it.
    identity:  identityRow(identityOf(instance)),
    port:      Number(values.port) || DEFAULT_WORKSPACE_PORT,
    scheme:    values.scheme === 'https' ? 'https' : DEFAULT_WORKSPACE_SCHEME,
    preview:   false,
    state:     'starting',
    createdAt: instance?.metadata?.creationTimestamp || '',
    image:     '',
    replicas:  0,
    ready:     0,
    detail:    'coming up',
  };
}

function workspaceFrom(namespace: Json, deployment: Json | undefined, pod?: Json, cluster?: string): DevWorkspace {
  const name = namespace.metadata.labels[LABEL_WORKSPACE];
  const annotations = namespace.metadata.annotations || {};
  const port = Number(annotations[WORKSPACE_PORT_ANNOTATION]) || DEFAULT_WORKSPACE_PORT;

  return {
    name,
    title:         annotations[WORKSPACE_TITLE_ANNOTATION] || '',
    namespace:     namespace.metadata.name,
    // The label where there is one, and the cluster it was read from otherwise: a workspace made
    // before this product could host them anywhere is in the cluster it is being listed from.
    cluster:       namespace.metadata.labels[LABEL_CLUSTER] || cluster || activeCluster(),
    app:           namespace.metadata.labels[LABEL_APP] || '',
    port,
    scheme:        annotations[WORKSPACE_SCHEME_ANNOTATION] === 'https' ? 'https' : DEFAULT_WORKSPACE_SCHEME,
    preview:       annotations[PREVIEW_ANNOTATION] === 'true',
    state:         stateOf(namespace, deployment, pod),
    createdAt:     namespace.metadata.creationTimestamp,
    image:         deployment?.spec?.template?.spec?.containers?.[0]?.image || '',
    replicas:      deployment?.spec?.replicas ?? 0,
    ready:         deployment?.status?.readyReplicas ?? 0,
    // The pod's own words where there is a pod, and the controller's where there is not.
    detail:        podDetail(pod) || (pod ? '' : replicaFailure(deployment)),
  };
}

/**
 * Whether a Deployment or a pod is the workspace itself rather than one of its sidecars.
 *
 * A sidecar carries the workspace's label too, deliberately, so that everything a workspace owns
 * can be found by one filter. That makes the label alone the wrong question here, and the two
 * readers of it answered differently: the list built a map with `set` in a loop, so the last
 * sidecar in the collection won, while the detail page used `find`, so the first did. A workspace
 * that had been stopped for an hour read Running in the list, with Stop offered, while its own
 * page offered Start.
 *
 * One predicate for both, and the absence of the sidecar label is what it asks, so a sidecar can
 * never be mistaken for the workspace whatever order the collection arrives in.
 */
function ownedByWorkspace(candidate: Json, name: string): boolean {
  const labels = candidate?.metadata?.labels || {};

  return labels[LABEL_WORKSPACE] === name;
}

/**
 * Every workspace in the cluster.
 *
 * The namespace is the record of a workspace and the Deployment is its state, so both are
 * fetched and joined here: a workspace that is being created has no Deployment yet, and one
 * being deleted has a namespace that outlives it. Both collections are asked for by label
 * (see WORKSPACE_FILTER) and filtered again below, which is a saving on a cluster of any size
 * and no change to what this returns.
 */
export async function listWorkspaces(cluster?: string): Promise<DevWorkspace[]> {
  // Explicit rather than through BASE, because this is the one thing in the product that asks
  // about a cluster other than the one being looked at: see listAllWorkspaces, which calls it
  // once per cluster and must not move BASE under whatever else is in flight.
  const from = clusterBase(cluster || activeCluster());
  const [namespaces, deployments, pods] = await Promise.all([
    devFetch(`${ from }/v1/namespaces?${ WORKSPACE_FILTER }`),
    devFetch(`${ from }/v1/apps.deployments?${ WORKSPACE_FILTER }`),
    // The third collection is what turns "Starting" into which part of starting. One request
    // for every workspace's pod, not one per workspace, so the list costs the same as it did.
    devFetch(`${ from }/v1/pods?${ WORKSPACE_FILTER }`).catch(() => null),
  ]);

  const byWorkspace = new Map<string, Json>();
  const podByWorkspace = new Map<string, Json>();

  for (const deployment of deployments.data || []) {
    const workspace = deployment.metadata?.labels?.[LABEL_WORKSPACE];

    if (workspace && ownedByWorkspace(deployment, workspace)) {
      byWorkspace.set(workspace, deployment);
    }
  }

  for (const pod of pods?.data || []) {
    const workspace = pod.metadata?.labels?.[LABEL_WORKSPACE];

    if (workspace && ownedByWorkspace(pod, workspace)) {
      podByWorkspace.set(workspace, pod);
    }
  }

  return (namespaces.data || [])
    .filter((namespace: Json) => !!namespace.metadata?.labels?.[LABEL_WORKSPACE])
    .map((namespace: Json) => {
      const name = namespace.metadata.labels[LABEL_WORKSPACE];

      return workspaceFrom(namespace, byWorkspace.get(name), podByWorkspace.get(name), cluster);
    })
    .sort((a: DevWorkspace, b: DevWorkspace) => a.name.localeCompare(b.name));
}

/**
 * Every workspace this person has, on every cluster.
 *
 * What the sidebar shows, because a workspace is a person's rather than a cluster's: somebody
 * with one on each of two clusters wants one list. A cluster that cannot be read contributes
 * nothing rather than taking the list down with it, which is the ordinary case for somebody with
 * access to one cluster out of several.
 */
/**
 * Which workspaces have a live Installation, and the cluster each belongs to, read from the LOCAL
 * management API. An Installation is a management object: it lives on `local` and is read without
 * ever going through a downstream cluster's proxy, so this read does not flap the way a downstream
 * Steve read does. It is the reliable answer to "does this workspace still exist", used below to
 * keep a workspace in the sidebar when its own cluster's live read momentarily drops it - a throw,
 * or a 200 with an empty collection while a reconnecting cluster-agent's Steve cache is still cold.
 * Returns null when even this read fails, so the caller keeps its previous list rather than trusting
 * an empty answer.
 */
async function liveInstanceClusters(): Promise<Map<string, { cluster: string, role: string, repo: string }> | null> {
  const response = await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/${ APP_INSTANCE }`).catch(() => null);

  if (!response) {
    return null;
  }

  const byWorkspace = new Map<string, { cluster: string, role: string, repo: string }>();

  for (const instance of (response.data || []) as Json[]) {
    const workspace = instance.metadata?.labels?.[LABEL_WORKSPACE];

    if (workspace && !instance.metadata?.deletionTimestamp) {
      byWorkspace.set(workspace, {
        cluster: instance.metadata?.labels?.[LABEL_CLUSTER] || DEFAULT_CLUSTER,
        role:    instance.metadata?.labels?.[LABEL_ROLE] || '',
        repo:    String(instance.spec?.values?.repo || '').trim(),
      });
    }
  }

  return byWorkspace;
}

/**
 * Every workspace's repository from its Installation, '' where it names none, or null when the
 * Installations could not be read. For a read that has to know before it asks GitHub; see
 * workspace-repos.mjs.
 */
export async function installationRepos(): Promise<Map<string, string> | null> {
  const instances = await liveInstanceClusters();

  return instances ? new Map([...instances].map(([name, { repo }]) => [name, repo])) : null;
}

/** dev-api's registrar ConfigMap: the same list dev-api serves, written when it changes. */
const REGISTRAR_CONFIGMAP = 'dev-workspaces';
/** A list taken this recently is answered from memory rather than asked for again. */
const REGISTRAR_REUSE_MS = 30_000;
/** dev-api looks every 15 s: a list nobody has looked at in this long is said to be "as of" then. */
const REGISTRAR_STALE_MS = 90_000;
/**
 * How long dev-api may go unanswered before the page says so, and the waits between asking again.
 *
 * One read that failed used to put "dev-api is not answering" on the sidebar at once, and a page
 * refresh is exactly when one fails: a roll leaves the proxy with nothing behind it for ten or twenty
 * seconds, and a request through Rancher's proxy and the apiserver's can fail on its own now and
 * then. The person saw a warning on a refresh while dev-api had been up the whole time (2026-11-14).
 * Now a read is asked again before it counts, the list as it last stood is shown quietly meanwhile,
 * and the warning waits until dev-api has been silent for longer than a roll takes.
 */
const REGISTRAR_QUIET_MS = 20_000;
const REGISTRAR_RETRY_MS = [1_000, 3_000];

/** The workspace list as dev-api keeps it: see /registrar. */
export interface RegistrarList {
  rev: number;
  changedAt: string;
  checkedAt: string;
  workspaces: DevWorkspace[];
}

/**
 * The list as this tab last took it - from a /registrar frame or answer - and when.
 *
 * One copy for the page. Every page re-read the `dev-workspaces` ConfigMap through Steve whenever it
 * wanted the list, and the sidebar ran its whole sweep on every /registrar frame to do so, though
 * the frame was the list. Now a frame is taken here (`takeRegistrar`), and `listAllWorkspaces`
 * answers from it.
 */
export const registrarState = reactive({
  list:    null as RegistrarList | null,
  takenAt: 0,
  /** The last ask of dev-api went unanswered. */
  failed:  false,
  /** Since when it has gone unanswered (0 while it answers), and why, for the warning's tooltip. */
  failedSince: 0,
  why:         '',
});

/** A /registrar frame or answer, taken if it is one. Its rows, or null when it is not a list. */
export function takeRegistrar(doc: Json): DevWorkspace[] | null {
  if (!doc || !Array.isArray(doc.workspaces)) {
    return null;
  }
  registrarState.list = {
    rev: Number(doc.rev) || 0, changedAt: String(doc.changedAt || ''), checkedAt: String(doc.checkedAt || ''), workspaces: doc.workspaces,
  };
  registrarState.takenAt = Date.now();
  registrarState.failed = false;
  registrarState.failedSince = 0;
  registrarState.why = '';

  return doc.workspaces;
}

/**
 * When the list was last known to be right, if that is not now: dev-api did not answer, or has
 * not looked at it in a while. '' when it is current. What the sidebar says instead of drawing a
 * list of its own.
 */
export function registrarAsOf(): string {
  const list = registrarState.list;

  if (!list) {
    return '';
  }
  const checked = Date.parse(list.checkedAt || list.changedAt || '');

  const silent = registrarState.failed && Date.now() - registrarState.failedSince >= REGISTRAR_QUIET_MS;

  if (silent || (Number.isFinite(checked) && Date.now() - checked > REGISTRAR_STALE_MS)) {
    return list.checkedAt || list.changedAt || '';
  }

  return '';
}

/** Why dev-api's last read failed, while it is failing: what the warning's tooltip says. */
export function registrarWhy(): string {
  return registrarState.failed ? registrarState.why : '';
}

/**
 * One read of the workspace list, as dev-api's /registrar document: through ui-aggregator-api (step C3),
 * which reads it from dev-api as the person, and through dev-api's service proxy only while the
 * aggregator is not there to ask (ui-aggregator-read.mjs). `window.__devCalls.reads()` says which served.
 * Also the poll floor of the `/registrar` watch (events.ts), so a page without its socket reads the same way.
 */
export function readRegistrarDoc(): Promise<Json> {
  return uiAggReadOr({
    resource:      'workspaces',
    viaAggregator: async() => uiAggRegistrarOf(await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }${ UI_AGG_WORKSPACES_PATH }`, { timeoutMs: 10_000 })),
    viaFallback:   () => devFetch(`${ DEV_API }/registrar`, { timeoutMs: 10_000 }),
    note:          notePageRead,
  });
}

/**
 * One read of every workspace's status, as dev-api's /workspaces/status document, the same way: the
 * aggregator's `workspacestatuses`, else dev-api's route. The rev, gen and error of each status, and the
 * document's at, checkedAt, holder and error, are dev-api's, untouched.
 */
export function readWorkspaceStatusDoc(): Promise<Json> {
  return uiAggReadOr({
    resource:      'workspacestatuses',
    viaAggregator: async() => uiAggStatusesOf(await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }${ UI_AGG_STATUSES_PATH }`, { timeoutMs: 10_000 })),
    viaFallback:   () => devFetch(`${ DEV_API }/workspaces/status`),
    note:          notePageRead,
  });
}

/** The one read of /registrar in flight, shared by every caller that asks while it is out. */
let registrarReading: Promise<Json | null> | null = null;

/**
 * dev-api's list, asked for again after a failure before the failure counts: see REGISTRAR_QUIET_MS.
 * Callers that ask at the same moment share the one read - a page load asked four times at once.
 */
function readRegistrar(): Promise<Json | null> {
  if (!registrarReading) {
    registrarReading = (async() => {
      let why = '';

      for (const pause of [0, ...REGISTRAR_RETRY_MS]) {
        if (pause) {
          await new Promise((done) => setTimeout(done, pause));
        }
        try {
          // Since C3 through ui-aggregator-api, with dev-api's route as the fallback; the failure that
          // counts, and that the warning's tooltip says, is whichever path was tried last.
          const doc = await readRegistrarDoc();

          if (doc && Array.isArray(doc.workspaces)) {
            return doc;
          }
          why = 'it answered without a list';
        } catch (e) {
          why = (e as Error)?.message || String(e);
        }
      }
      registrarState.why = why;

      return null;
    })().finally(() => {
      registrarReading = null;
    });
  }

  return registrarReading;
}

/** The ConfigMap as last written: the list when dev-api does not answer. */
async function storedRegistrar(): Promise<RegistrarList | null> {
  const cm = await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ REGISTRAR_CONFIGMAP }`).catch(() => null);
  const doc = cm?.data?.['workspaces.json'];

  try {
    const parsed = doc ? JSON.parse(doc) : null;

    return parsed && Array.isArray(parsed.workspaces) ? {
      rev: 0, changedAt: parsed.changedAt || parsed.at || '', checkedAt: parsed.at || '', workspaces: parsed.workspaces,
    } : null;
  } catch {
    return null;
  }
}

/**
 * Every workspace this person has, for the sidebar and every page that lists them.
 *
 * dev-api's list: the one this tab last took, if recent, else one GET of /registrar (served from
 * dev-api's memory). When dev-api does not answer, the list as it last stood - and `registrarAsOf`
 * says since when - never a second derivation: reading every cluster live did not know about a
 * delete in progress and brought deleted workspaces back.
 */
export async function listAllWorkspaces(): Promise<DevWorkspace[]> {
  const held = registrarState.list;

  if (held && Date.now() - registrarState.takenAt < REGISTRAR_REUSE_MS) {
    return held.workspaces;
  }
  const rows = takeRegistrar(await readRegistrar());

  if (rows) {
    return rows;
  }
  registrarState.failed = true;
  registrarState.failedSince = registrarState.failedSince || Date.now();
  if (held) {
    return held.workspaces;
  }
  const stored = await storedRegistrar();

  if (stored) {
    registrarState.list = stored;

    return stored.workspaces;
  }

  return [];
}

/**
 * One workspace, or null if it is not there.
 *
 * Its own namespace and that namespace's Deployment, not listWorkspaces filtered down: a
 * workspace already knows where it lives, and the detail page asks this every five seconds.
 * Through the list it would be every workspace in the cluster, twice, to read one back.
 *
 * The Deployment comes from the namespace's collection rather than by name for the reason
 * workspaceService does the same: a workspace in the moment between its namespace and its
 * Deployment answers 200 with nothing in it instead of a 404 the console keeps. The namespace
 * itself is asked for by name, where a 404 is the honest answer to a workspace that has been
 * deleted, and is what puts the page's "there is no workspace called ..." banner up.
 */
export async function getWorkspace(name: string): Promise<DevWorkspace | null> {
  const namespace = workspaceNamespace(name);
  /*
   * The Installation is read beside the namespace, for one field: `repo`.
   *
   * A workspace's row is built from its namespace, its Deployment and its pod, and none of the
   * three carries which repository the work is in - that is a value on the Installation. So the
   * page's own workspace object had no repo, `repo()` on the rail fell back to rancher/dashboard,
   * and every GitHub read the PAGE made went to the wrong repository even after the registrar
   * had been taught to carry it. The registrar feeds the sidebar; this feeds the page, and
   * fixing one is not fixing the other - which is how `lte-pr-1202` came to upload its evidence
   * to `rancher/dashboard/pull/1202`, a number that is an issue there, and sit on an issue page
   * for sixty seconds waiting for a pull request's uploader.
   *
   * A fourth request in a call that already makes three, in parallel with them, and a failure
   * is simply no repo - which is the default, and exactly where this was before.
   */
  const [record, deployments, pods, instance] = await Promise.all([
    devFetch(`${ BASE }/v1/namespaces/${ namespace }`).catch(() => null),
    devFetch(`${ BASE }/v1/apps.deployments/${ namespace }`).catch(() => null),
    devFetch(`${ BASE }/v1/pods/${ namespace }`).catch(() => null),
    // On `local` explicitly, not `BASE`: every workspace's Installation lives on local whatever
    // cluster the workspace itself runs on, and BASE follows the workspace - so a downstream one
    // would 404 here and quietly lose its repository again.
    devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/${ APP_INSTANCE }s/${ name }`, { timeoutMs: 4000 }).catch(() => null),
  ]);

  // A namespace without the label is not a workspace, whatever it is called.
  if (!record || record.metadata?.labels?.[LABEL_WORKSPACE] !== name) {
    return null;
  }

  const deployment = (deployments?.data || []).find((candidate: Json) => ownedByWorkspace(candidate, name));
  const pod = (pods?.data || []).find((candidate: Json) => ownedByWorkspace(candidate, name));

  // What it is for, from the same Installation's labels (step 17); its row's while that read failed.
  const built = { ...workspaceFrom(record, deployment, pod), identity: instance ? identityRow(identityOf(instance)) : workspaceIdentity(name) };
  const repo = String(instance?.spec?.values?.repo || '').trim();

  return repo ? { ...built, repo } : built;
}

/**
 * What a workspace is for, as the list this tab last took says (step 17): the identity dev-api put on
 * its row, from its Installation's labels. Before the list has come, what its name says. Synchronous,
 * for the pages that draw from a name alone.
 */
export function workspaceIdentity(name: string): WorkspaceIdentity {
  const row = (registrarState.list?.workspaces || []).find((workspace: Json) => workspace?.name === name);

  return identityOf(row || { name }) as WorkspaceIdentity;
}

/**
 * Make a workspace: by dev-api, which is the one place workspaces are made (workspace-service.ts).
 * It answers once the Installation exists, and renders, wakes and prepares it on its own from there.
 *
 * Every workspace runs on the local cluster now: the downstream placement this used to work out
 * (a workspace beside the Rancher it develops against) had no workspace left using it.
 */
export async function createWorkspace(store: Store, name: string, appId: string, cluster?: string, values: Record<string, unknown> = {}, title = '', role = ''): Promise<string> {
  void store;
  if (cluster && cluster !== DEFAULT_CLUSTER) {
    throw new Error('Workspaces are made on the local cluster; every one runs there now.');
  }
  const { requestWorkspace } = await import('./workspace-service');
  const answer = await requestWorkspace({
    name, app: appId, title, repo: typeof values.repo === 'string' ? values.repo : undefined, rancherUrl: typeof values.rancherUrl === 'string' ? values.rancherUrl : undefined, role: role || undefined,
  });

  // The name dev-api made it under, which is the one to open: it, not this page, decides (step 17).
  return answer?.name || name;
}

/**
 * Which part this workspace is for, written onto its AppInstance so the nav groups it there.
 *
 * The label has been read in three places since the nav had groups (LABEL_ROLE) and written in
 * none: the role was whatever the name implied, so the only way to move a workspace between
 * groups was to call it something else. A bug's workspace is the case that needs it - the same
 * `sure-<n>` is a review this morning and a reproduction this afternoon, and the name cannot say
 * which.
 *
 * On `local` explicitly: every workspace's AppInstance lives there whatever cluster the workspace
 * runs on, and BASE follows the workspace.
 *
 * Quiet on failure, and deliberately so. Nothing depends on the label - the nav falls back to
 * what the name implies - and this is called on the way to starting work, where a failed PATCH
 * must not be what stops a conversation from opening.
 */
export async function setWorkspaceRole(name: string, role: string): Promise<void> {
  try {
    const { setWorkspaceRoleVia } = await import('./workspace-service');

    await setWorkspaceRoleVia(name, role);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[dev] could not set the role of ${ name } to ${ role }`, e);
  }
}

/**
 * Start or stop a workspace.
 *
 * A stop is made as the person, through ui-aggregator-api (step C2): a scale of the workspace's
 * Deployment to 0, which the apiserver authorizes as them twice (the workspace's scale, then the
 * Deployment's). dev-api's route is the fallback, and only while the aggregator is not there to ask
 * (a 404 on a cluster without it, a 503 while it rolls out); a refusal is the person's answer and is
 * shown, not routed around. Which path each stop took is in `window.__devCalls.writes()`.
 *
 * A start stays with dev-api: it writes the product's objects into the namespace again (the pod's
 * ServiceAccount and bindings, the terminal scripts) with its own account before it scales, and
 * moving those is step C4's, through dev-api's interface with the caller attached.
 */
export async function setWorkspaceRunning(name: string, running: boolean, cluster?: string, reason = ''): Promise<void> {
  // Both paths act on the local cluster, where every workspace's Deployment is.
  void cluster;
  const { setWorkspaceRunningVia } = await import('./workspace-service');

  if (running || reason) {
    await setWorkspaceRunningVia(name, running, { reason });
  } else {
    const { stopWorkspace } = await import('./ui-aggregator');

    await stopWorkspace(name, () => setWorkspaceRunningVia(name, false));
  }
  // Its pod is going, or a new one is coming: the name this page remembered is no longer the one.
  forgetPod(workspaceNamespace(name));
}

/**
 * Run something in the agent pod, which is the one pod that has every workspace's tree.
 *
 * The trees live on the node, under one directory the agent pod mounts (/workspaces) so that a
 * conversation there can work in one. dev-api mounts the same root and does the tidying from there
 * (see dev-api/housekeeping.mjs); this is only runHousekeepingFallback's, for a dev-api that does not.
 */
async function inAgentPod(script: string): Promise<string> {
  const w = window as unknown as Record<string, Json>;
  const agents = w.__agents;
  const pod = await agents?.agent?.pod?.().catch(() => null);

  if (!pod) {
    throw new Error('The agent pod is not running, so the workspaces on the node cannot be reached.');
  }

  // The agent pod is on the local cluster, not whatever workspace BASE currently points at, so pin
  // this exec to local - otherwise, opened from a downstream workspace, it would exec into a cluster
  // the agent pod is not in.
  return podExecOnce(agents.agent.namespace, pod, agents.agent.container, ['/bin/sh', '-c', script], clusterBase(DEFAULT_CLUSTER));
}

/** A workspace's name, or nothing: what may be interpolated into a path in a script run as root. */
function safeName(name: string): string {
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ? name : '';
}

/**
 * The tag beside a live workspace's artifacts: what made them and what they are about.
 *
 * Written into a live workspace's artifacts directory as soon as there is one, so the files are
 * self-describing from the moment they exist - and carried into the kept set when the workspace's tree
 * goes. Keeping the set is dev-api's alone since step 21 of the data-model refactor (housekeeping.mjs,
 * captureArtifacts), whichever way the workspace went.
 */
export const ARTIFACT_TAG = '.set.json';

/** One place artifacts come from: a workspace still running, or a set kept from a deleted one. */
export interface ArtifactSource {
  /** The workspace that made them, which for a kept set is also the set's name. */
  workspace: string;
  /** Whether the workspace is still there, which decides how its files are addressed. */
  live: boolean;
  /** What it is about, from the tag beside the files or from the name. 0 when neither says. */
  issue: number;
  pr: number;
  /** When it was kept, or when its newest file was written. */
  at: string;
  /** How many files there are, which is all this listing needs to say about them. */
  files: number;
}

/**
 * Tag every workspace's artifacts with what they are about, where that has not been done.
 *
 * Written once per workspace and never rewritten: the tag is the first thing that knew, and
 * anything that edits it afterwards - a person pointing a differently-named workspace at an issue
 * - has a better claim to it than this sweep does. dev-api does this itself now; this is only for
 * a dev-api that does not, by way of runHousekeepingFallback.
 */
async function tagWorkspaceArtifacts(workspaces: { name: string; identity?: WorkspaceIdentity }[]): Promise<void> {
  // Each with what it is about, from the identity its row carries (step 17).
  const named = (workspaces || []).map((workspace) => ({ name: safeName(workspace.name), is: identityOf(workspace) })).filter((w) => w.name);

  if (!named.length) {
    return;
  }
  const at = new Date().toISOString();
  // One line per workspace, each naming its own directory rather than setting a variable: a
  // `d=... [ -d "$d" ]` on one line is a prefix assignment, so the test reads the value from
  // before it and nothing is ever tagged.
  const script = named.map(({ name, is }) => {
    const { issue, pr } = is;
    const dir = `/workspaces/${ name }/artifacts`;
    const tag = `${ dir }/${ ARTIFACT_TAG }`;

    return `[ -d "${ dir }" ] && [ ! -f "${ tag }" ] && printf '%s' '{"workspace":"${ name }","issue":${ issue },"pr":${ pr },"taggedAt":"${ at }"}' > "${ tag }" 2>/dev/null; true`;
  }).join('\n');

  await inAgentPod(script).catch(() => '');
}

/**
 * Keep a few node_modules templates, not one per lockfile ever seen.
 *
 * A template costs nothing while a workspace is linked to it - the files are the same inodes -
 * but the moment the last workspace on that lockfile goes, the gigabyte is the template's alone.
 * rancher/dashboard's lockfile changes often enough that "one per lockfile, for ever" is a leak
 * with a slow fuse.
 *
 * Three, newest first: enough that a workspace made from a slightly older branch still links,
 * few enough that the set stays bounded. A template that is still shared costs nothing to keep
 * and nothing to delete - the inodes survive in the workspaces that link them.
 */
async function pruneModuleTemplates(keep = 3): Promise<void> {
  await inAgentPod(
    `cd /workspaces/.shared/template 2>/dev/null && ls -1dt */ 2>/dev/null | tail -n +${ keep + 1 } | xargs -r rm -rf; echo TEMPLATES-PRUNED`,
  ).catch(() => '');
}

/** When this tab last asked, across a reload. sessionStorage is per tab, which is the unit wanted. */
const HOUSEKEEPING_ASKED_KEY = 'dev-housekeeping-asked';
let housekeepingAsked = 0;

function lastHousekeepingAsk(): number {
  try {
    return Math.max(housekeepingAsked, Number(sessionStorage.getItem(HOUSEKEEPING_ASKED_KEY)) || 0);
  } catch {
    return housekeepingAsked;
  }
}

/**
 * The node's tidying, from this tab, only if dev-api is not doing it. Safe to call on every refresh.
 *
 * dev-api sweeps on its own (see dev-api/housekeeping.mjs), so this normally asks once per half hour
 * and is told there is nothing to do. A dev-api that does not say so - not rolled yet, down, on a
 * read-only mount - leaves the work here, and the half hour is what stops that being a socket per
 * refresh: it is spent before the question, so no answer can bring the rate back up.
 *
 * Templates and tags, not trees. Removing a tree from here could only ever happen when the registrar
 * was stale and the list had fallen back to the clusters, which leave out every workspace that is
 * only a directory: those are the trees a person is meant to be able to open, and that list is the
 * one reason they would look unowned.
 *
 * A workspace on another cluster keeps its tag from here whatever dev-api says. Its tree is an sshfs
 * mount in the agent pod, which dev-api cannot see, so nothing else can reach it: one exec per half
 * hour, and none on a Rancher with no such workspace.
 */
export async function runHousekeepingFallback(workspaces: { name: string; cluster?: string }[]): Promise<void> {
  const now = Date.now();

  // Housekeeping is the cluster's, an administrator's to ask for or do (decision 17): anyone else's page does neither.
  if (installState.admin !== true || !workspaces?.length || !browserFallbackDue(lastHousekeepingAsk(), now)) {
    return;
  }
  housekeepingAsked = now;
  try {
    sessionStorage.setItem(HOUSEKEEPING_ASKED_KEY, String(now));
  } catch { /* the module's copy still holds it for this page */ }

  const answer = await devFetch(`${ DEV_API }/housekeeping`).catch(() => null);

  if (answer?.housekeeping === true) {
    await tagWorkspaceArtifacts(workspaces.filter((w) => (w.cluster || DEFAULT_CLUSTER) !== DEFAULT_CLUSTER));

    return;
  }
  note('housekeeping', 'dev-api is not tidying the node, so this tab did, at most once per half hour');
  await tagWorkspaceArtifacts(workspaces);
  await pruneModuleTemplates();
}

/**
 * Delete the namespace, which takes the Deployment, the Service and the pod with it.
 *
 * The one thing the namespace does not take is the RoleBinding that let this workspace read the
 * shared credentials, since that lives in the product's own namespace. It is deleted here so a
 * deleted workspace leaves nothing behind that names it.
 */
export async function deleteWorkspace(store: Store, name: string, reason = ''): Promise<void> {
  // By dev-api, all of it: the conversations (in the agent pod, which nothing else takes), the
  // tools, the Installation and the Bundle and namespace it takes, the shares, the credentials
  // binding, and the tree on the node with its artifacts kept first. A part that is already gone
  // is not a failure, so a delete pressed twice, or run on a half-deleted workspace, finishes.
  void store;
  const { deleteWorkspaceVia } = await import('./workspace-service');

  await deleteWorkspaceVia(name, true, reason);
}

/**
 * A running pod in a namespace carrying all of the given labels, or null while there isn't
 * one.
 *
 * A terminal needs a pod by name because exec is a subresource of the pod, not of the
 * Deployment or the Service. `Running` is the bar rather than `Ready`: a pod that is up but
 * failing its probes is exactly the one someone wants a shell in, and the pod this dashboard
 * is served from is not Ready until it has finished compiling, which is minutes.
 *
 * Steve ignores labelSelector (see WORKSPACE_FILTER), so the matching is done here.
 */
export async function findPod(namespace: string, labels: Record<string, string>, own?: string, base = BASE): Promise<string | null> {
  return (await findRunningPod(namespace, labels, own, base))?.metadata?.name || null;
}

async function findRunningPod(namespace: string, labels: Record<string, string>, own?: string, base = BASE): Promise<Json | null> {
  // Bounded, because this is asked on the way to drawing a page and the answer can be "there is
  // no cluster to ask". Five seconds is longer than the local answer (tens of milliseconds) and
  // shorter than anybody waits for a page; a workspace that is simply slow to answer reads as
  // "no pod yet", which is what the next poll corrects.
  const pods = await devFetch(`${ base }/v1/pods/${ namespace }`, { timeoutMs: 5000 }).catch(() => null);

  return (pods?.data || []).find((pod: Json) => (
    Object.entries(labels).every(([key, value]) => pod.metadata?.labels?.[key] === value) &&
    // A workspace's sidecars are in its namespace and carry its label, so without this a terminal
    // could open in whichever of them the collection happened to list first.
    (!own || ownedByWorkspace(pod, own)) &&
    pod.status?.phase === 'Running' &&
    !pod.metadata?.deletionTimestamp
  )) || null;
}

/**
 * The pod running a workspace itself, or null while there isn't one. Remembered for a minute, and
 * forgotten when an exec into it fails or the workspace is started or stopped from here
 * (pod-memo.mjs): it was a LIST before every exec.
 */
export async function workspacePod(name: string): Promise<string | null> {
  const namespace = workspaceNamespace(name);
  const pod = await runningPods.lookup(`${ BASE }|${ namespace }`, namespace, async() => {
    const found = await findRunningPod(namespace, { [LABEL_WORKSPACE]: name }, name);

    return found ? { name: found.metadata.name, startedAt: Date.parse(found.status?.startTime || '') || 0 } : null;
  });

  return pod?.name || null;
}

/**
 * How many times a workspace pod's container has restarted, or null when that cannot be read.
 *
 * A restarted container keeps its pod's name and loses its root filesystem, and so whatever apt
 * installed there. The name alone would call that the same pod.
 */
export async function workspaceContainerRestarts(namespace: string, pod: string): Promise<number | null> {
  const found = await devFetch(`${ BASE }/v1/pods/${ namespace }/${ pod }`, { timeoutMs: 5000 }).catch(() => null);
  const restarts = (found?.status?.containerStatuses || []).find((c: Json) => c.name === WORKSPACE_CONTAINER)?.restartCount;

  return Number.isInteger(restarts) ? restarts : null;
}

/**
 * The last line the workspace's container printed, or '' if there is nothing to read.
 *
 * Asked for only while a workspace is starting, and only by the page that is showing one, since
 * this is the pod's log rather than a summary and a list of them would be a request per row. It
 * is the difference between "Starting up" and knowing it is four minutes into a yarn install.
 */
export async function workspaceLogTail(name: string, pod: string): Promise<string> {
  return podLogTail(workspaceNamespace(name), pod, WORKSPACE_CONTAINER);
}

/**
 * What the workspace page reads of a start when dev-api cannot say (workspace-start-view.mjs startRead): the
 * workspace's newest pod in any phase, that pod's events, and the last 3 lines of its container once it has
 * restarted. Read as the person; a failed read is no pod, which reads as the first step.
 */
export async function workspaceStartPieces(name: string): Promise<{ pod: Json | null; events: Json[]; logTail: string }> {
  const namespace = workspaceNamespace(name);
  const pods = await devFetch(`${ BASE }/v1/pods/${ namespace }`, { timeoutMs: 5000 }).catch(() => null);
  const pod = (pods?.data || []).filter((candidate: Json) => ownedByWorkspace(candidate, name))
    .sort((a: Json, b: Json) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')))[0] || null;

  if (!pod) {
    return { pod: null, events: [], logTail: '' };
  }
  const podName = pod.metadata?.name;
  const events = await devFetch(`${ BASE }/api/v1/namespaces/${ namespace }/events?fieldSelector=${ encodeURIComponent(`involvedObject.name=${ podName }`) }`, { timeoutMs: 5000 }).catch(() => null);
  const restarted = (pod.status?.containerStatuses || []).some((c: Json) => c.name === WORKSPACE_CONTAINER && c.restartCount > 0);

  return { pod, events: events?.items || [], logTail: restarted ? await podLogTail(namespace, podName, WORKSPACE_CONTAINER, 3) : '' };
}

/**
 * The last line a container printed (or its last `lines`), or '' if there is nothing to read.
 *
 * Not through devFetch: this is the apiserver's log subresource, which answers text rather than
 * JSON, and a 404 from it (a pod that has just gone) is an ordinary answer rather than an error.
 */
export async function podLogTail(namespace: string, pod: string, container: string, lines = 1): Promise<string> {
  const url = `${ BASE }/api/v1/namespaces/${ namespace }/pods/${ pod }/log?container=${ container }&tailLines=${ lines }&timestamps=false`;

  try {
    const resp = await fetch(url, { cache: 'no-store' });

    if (!resp.ok) {
      return '';
    }

    return (await resp.text()).trim().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/**
 * A workspace's Service, or null if it has none.
 *
 * Fetched on its own rather than folded into listWorkspaces, because the list has no column
 * for it and the detail page is already fetching the pod. The alternative, describing the
 * Service from the template, is how the detail page came to report a port nothing was
 * listening on.
 */
export async function workspaceService(name: string): Promise<DevService | null> {
  const namespace = workspaceNamespace(name);
  // The namespace's collection rather than the one Service by name, so a workspace that has
  // none (a create that failed after the namespace) answers 200 with nothing in it. Asked
  // for by name it would answer 404, and the detail page asks every five seconds.
  const services = await devFetch(`${ BASE }/v1/services/${ namespace }`).catch(() => null);
  const service = (services?.data || []).find((svc: Json) => svc.metadata?.name === namespace);

  if (!service) {
    return null;
  }

  return {
    name:     service.metadata?.name,
    port: service.spec?.ports?.[0]?.port,
  };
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
export const CREDENTIALS_KEY = 'credentials.json';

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

/** The CDP endpoint a DOWNSTREAM workspace uses: the agent pod's tunnel of github-browser into it. */
export const GITHUB_BROWSER_CDP_DOWNSTREAM = 'http://127.0.0.1:9223';

/**
 * The shared browser's CDP endpoint as something that can actually be connected to: by IP.
 *
 * Chromium refuses a Host header that is not localhost or an IP - its guard against DNS
 * rebinding - so `http://github-browser.dev-system.svc.cluster.local:9222` answers 500 to every
 * client, while the same request to the Service's ClusterIP answers 200. dev-api has always
 * resolved it before use (cdpBase); nothing wrote the resolved form down for the *agents*, so an
 * agent handed the service name got a 500 from every CDP call and had to discover the guard, run
 * `getent hosts` itself, and thread `CDP=http://<ip>:9222` through every command afterwards.
 *
 * The ClusterIP rather than a pod IP: it is stable for the life of the Service, and this is read
 * again on every action, so a Service that was recreated corrects itself on the next one.
 */
export async function sharedBrowserCdp(): Promise<string> {
  const service = await devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/services/${ DEV_SYSTEM_NAMESPACE }/${ GITHUB_BROWSER_NAME }`, { timeoutMs: 5000 }).catch(() => null);
  const ip = service?.spec?.clusterIP;

  return ip && ip !== 'None' ? `http://${ ip }:9222` : GITHUB_BROWSER_CDP;
}

const GITHUB_BROWSER_NAME = 'github-browser';
// Pinned by digest (P2's R18): two installs of one Dev version pull the same browser. It was `:latest`, which
// linuxserver rebuild often, so two clusters set up a day apart ran different Chromiums. The digest is the multi-arch
// index (amd64 and arm64) that `latest` named on 2026-11-28. A cluster that already has the Deployment keeps the
// image it has: ensure() only creates.
export const GITHUB_BROWSER_IMAGE = 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4c3ff93ae0440c5b5d22ff5ae0a3c2898e292cf4d0bcd1ef9088e';
// The node hostPath for its profile: NODE_BROWSER (node-folders.mjs). On a cluster that had the
// extension-studio `browser`, the folder that one used, so the github.com login a person signed in once
// carried the move with no re-sign-in. Only one Chromium may use it at a time.
// Opens github.com on start (where a human signs in), with CDP on 127.0.0.1:9222 (cdp-proxy then
// exposes it on the pod IP). The flags are the linuxserver/chromium container's own.
const GITHUB_BROWSER_CHROME_CLI = 'https://github.com/ --no-first-run --start-maximized --disable-infobars --disable-session-crashed-bubble --hide-crash-restore-bubble --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --allow-insecure-localhost --ignore-certificate-errors --remote-debugging-port=9222 --allow-running-insecure-content';

/** Where the dev server's pod lives, which is the pod the global terminals attach to. */
const DEV_POD_NAMESPACE = POD_NAMESPACE;
export const GLOBAL_SERVICE_ACCOUNT = 'dev-global-terminal';

/** Create if it is not there; leave it alone if it is. */
/**
 * Create it, and keep one field of it current if it is already there.
 *
 * `ensure` below is create-if-missing, which is right for almost everything here: rewriting an
 * object every time a dashboard loads is how this product once replaced running pods for
 * nothing. A ClusterRole is the exception. It is this extension's own, nobody else edits it,
 * and a version that needs a verb the deployed role does not grant fails at the moment it is
 * used - quietly, in a pod, in a sweep nobody is watching. So its rules are compared and
 * written when they differ, and nothing else about it is touched.
 */
async function ensureRules(type: string, name: string, body: Json, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  if (await installPinned(`${ type }/${ name }`)) {
    return;
  }

  const path = `${ base }/v1/${ type }/${ name }`;
  // Its own, as ensureVersioned has: it named one that only exists inside ensureVersioned, so on a cluster without the
  // object the create threw a ReferenceError, was recorded as a problem, and the role was never made. Only a fresh
  // install takes that path; a cluster that already has the roles never did.
  const stampedLabels = (labels?: Json) => ({ ...(labels || {}), [VERSION_LABEL]: OUR_VERSION });
  const existing = await devFetch(path).catch(() => null);

  if (!existing) {
    try {
      await devFetch(`${ base }/v1/${ type }`, {
        method: 'POST',
        body:   JSON.stringify({ ...body, metadata: { ...body.metadata, labels: stampedLabels(body.metadata?.labels) } }),
      });
      noteInstall(`${ type }/${ name }`, null);
    } catch (e: any) {
      const why = String(e?.message || e);

      noteInstall(`${ type }/${ name }`, /409|already exists/i.test(why) ? null : why.slice(0, 200));
    }

    return;
  }

  const stamped = String(existing.metadata?.labels?.[VERSION_LABEL] || '');
  const putBack = !!stamped && laterThan(stamped, OUR_VERSION) && pinnedHere();

  if (!putBack && stamped && laterThan(stamped, OUR_VERSION)) {
    return;
  }

  if (JSON.stringify(existing.rules) !== JSON.stringify(body.rules) || (putBack && stamped !== OUR_VERSION)) {
    try {
      await devFetch(path, {
        method: 'PUT',
        body:   JSON.stringify({ ...existing, metadata: { ...existing.metadata, labels: stampedLabels(existing.metadata?.labels) }, rules: body.rules }),
      });
      noteInstall(`${ type }/${ name }`, null);
    } catch (e: any) {
      const why = String(e?.message || e);

      noteInstall(`${ type }/${ name }`, /409/i.test(why) ? null : why.slice(0, 200));
    }
  }
}

/**
 * The namespace everything this extension runs lives in.
 *
 * Its own function because three separate `ensure*` calls write into `dev-system` and only one of
 * them created it - `ensureDevRbac`, which runs once per dashboard load against `local` and never
 * against anything else. So on a downstream cluster the dev-api ConfigMap was POSTed into a
 * namespace that did not exist, the POST failed, `.catch(() => null)` ate it, and the cluster was
 * left with no API and nothing anywhere saying so. Creating a workspace there then waited on a
 * service that was never going to appear.
 *
 * Idempotent and cheap: a GET that finds it does nothing. Called first by each of the three.
 */
/**
 * What the install could not do, and why.
 *
 * Every `ensure` here swallows its failure, which is right - this runs on every dashboard load,
 * for every user, including ones with no permission to create any of it, and a toast about RBAC
 * in front of somebody reading a pull request helps nobody. But swallowed and *unrecorded* means
 * a cluster can be missing its API with nothing anywhere saying so, which is how a workspace
 * comes to wait forever on a service that was never created.
 *
 * So: quiet, and written down. The page can ask.
 */
const installFailures = new Map<string, string>();

/**
 * Everything this extension needs on a cluster, in the order it has to happen.
 *
 * It was four calls fired side by side from `product.ts`, each with its own `.catch(() => {})`,
 * in no order and with no relationship to each other - which is how `dev-system` came to be
 * created by one of them while two others wrote into it. Side by side also meant the three
 * namespace-creators raced on every fresh cluster, so two of them always lost.
 *
 * In order, and sequential: identities and the namespace, the API that writes into it, the
 * browser that uploads through it, and the template a new Rancher needs so there is something to
 * make a workspace from. Each step is create-if-missing, so on a cluster that has them this is a
 * handful of GETs.
 *
 * Never throws. It runs on every dashboard load for every user, including ones with no permission
 * to create any of it; what went wrong is in `installProblems()` rather than in front of somebody
 * reading a pull request.
 */
export async function installDevResources(store: Store): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  registerInstallRetry(() => installDevResources(store));
  await probeDevApiHealth();
  markInstallStarted();

  // ── P2: row 1, Cluster check (install-setup.ts): the two namespaces and a dry run of the agent pod, before any
  // workload. A refusal stops here with nothing but the namespaces made (R11). ──
  const { runClusterCheck, startSetupBeat } = await import('./install-setup');

  if (installState.setupStartedAt && !installState.setupDoneAt) {
    startSetupBeat();
  }
  if (!(await runClusterCheck())) {
    resolveClusterChecked(false);
    resolveServicesInstalled();
    await verifyInstallNow();

    return;
  }
  resolveClusterChecked(true);
  // Retry setup: pods waiting out an image pull's back-off are made again now (install-readiness.ts).
  if (installState.retrying) {
    const { kickWaitingPods } = await import('./install-readiness');

    await kickWaitingPods().catch(() => undefined);
  }
  // A Retry setup after the check had refused: the agent's installer (main.ts) gave up on the first pass, so it runs here.
  if (installState.retrying) {
    const { ensureAgent } = await import('./agent');

    setInstallStep('agent', 'running');
    ensureAgent().then(
      () => setInstallStep('agent', 'running', 'Created; waiting for the pod to run…'),
      (e) => setInstallStep('agent', 'failed', String(e?.message || e).slice(0, 160)),
    );
  }

  setInstallStep('rbac', 'running');
  await ensureDevRbac().then(
    () => setInstallStep('rbac', 'ready'),
    (e) => setInstallStep('rbac', 'failed', String(e?.message || e).slice(0, 160)),
  );

  // P2: during a setup, the workspace types before dev-api starts. dev-api looks for them once when it starts, and on a
  // setup made again after a removal its pod starts within seconds (its image is on the node): without them it said
  // "this cluster has no such type" and never reconciled a workspace until it was restarted.
  if (installState.setupStartedAt && !installState.setupDoneAt) {
    setInstallStep('apps', 'running');
    const { ensureAppsPlusCrds } = await import('./apps-plus');

    await ensureAppsPlusCrds().catch(() => false);
  }

  setInstallStep('extApi', 'running');
  setInstallStep('devApi', 'running');
  setInstallStep('uiAgg', 'running');
  // ── onboarding: rows are settled by what the cluster says (install-readiness.ts), not by this returning ──
  await ensureWorkspaceApi().then(
    () => {
      setInstallStep('extApi', 'running', 'Created; waiting for it to run…');
      setInstallStep('devApi', 'running', 'Created; waiting for it to run…');
      setInstallStep('uiAgg', 'running', 'Created; waiting for it to run…');
    },
    (e) => {
      const msg = String(e?.message || e).slice(0, 160);

      setInstallStep('devApi', 'failed', msg);
    },
  );
  // The agent pod may roll now (install-state.ts, whenServicesInstalled).
  resolveServicesInstalled();

  // Its own row now (P2's R10): a failure is said, not swallowed. It never holds the gate.
  setInstallStep('browser', 'running');
  await ensureGithubBrowser().then(
    () => setInstallStep('browser', 'running', 'Created; waiting for it to run…'),
    (e) => setInstallStep('browser', 'failed', String(e?.message || e).slice(0, 160)),
  );

  setInstallStep('apps', 'running');
  const { ensureDefaultApp } = await import('./apps');

  // P2: during a setup consented to on this page, the templates go through the CRDs' own API (apps.ts).
  await ensureDefaultApp(store, { fresh: !!installState.setupStartedAt && !installState.setupDoneAt }).then(
    () => setInstallStep('apps', 'running', 'Created; checking its CRDs…'),
    (e) => setInstallStep('apps', 'failed', String(e?.message || e).slice(0, 160)),
  );

  await probeDevApiHealth();
  await verifyInstallNow();
  markInstallCompleted();
  // ── end onboarding ──
}

/** Check whether dev-api answers /health through Rancher's service proxy. */
export async function probeDevApiHealth(): Promise<boolean> {
  // Decision 17: a page that is not an administrator's (Rancher's answer, not dev-api's) asks GET /me alone, never /live,
  // which answers only an administrator, so its load is refused nothing (U1).
  if (installState.admin === false) {
    return probeAsPerson();
  }
  // Since multi-user R2 (P2.15) /live and /system/health answer only an administrator (route-guard.mjs class `a`), and
  // anyone else 403, before Finish and after: their 403 is asked again of GET /me, below.
  const live = await devFetch(`${ DEV_API }/live`, { timeoutMs: 8_000 }).then(() => 0, (e: Json) => Number(e?.status) || -1);

  if (live && live !== 403) {
    // A service that is not there or not answering (5xx, or no answer: 0), or anything else it said.
    markDevApiReachable(false, Math.max(live, 0));

    return false;
  }
  // Multi-user P2.13: whether this person waits on Finish, known before the page is told dev-api answers, so its pages
  // never flash before the gate's `finish` view; asked again on each probe while they wait, which is how it lifts.
  // Since R2 GET /me answers 409 until Finish, with the form in its body (meNow.finish); /system/health's
  // `update.finish` says it too, to an administrator.
  const me = await readMe(!!installState.finish);
  const form = meRecordFinishForm(me) || meNow.finish;

  // GET /me refused as well (403, known with no record) is someone with no road to Workbench until phase 5 binds one:
  // the no-access state on every page, and nothing read after it (design review R4-M1). GET /me failing another way
  // says no more than /live's refusal did.
  if (live === 403 && !me && !form) {
    if (meNow.known) {
      markNoAccess();
    } else {
      markDevApiReachable(false, 403);
    }

    return false;
  }
  const health = form || me || live ? null : await devFetch(`${ DEV_API }/system/health`, { timeoutMs: 8_000 }).catch(() => null);

  markFinish(form || finishOfHealth(health));
  markDevApiReachable(true);

  return true;
}

/**
 * The probe of a page that is not an administrator's (decision 17, design review §12): GET /me says it all. A record is
 * the drawer's state (the pages are not theirs yet), a 403 the no-access state, a 409 the Finish card, and a failure
 * of another kind the blocked gate, as dev-api not answering was before.
 */
async function probeAsPerson(): Promise<boolean> {
  const me = await readMe(!!installState.finish);
  const form = meRecordFinishForm(me) || meNow.finish;

  markDrawerOnly(!!me && !form);
  if (me || form) {
    markFinish(form);
    markDevApiReachable(true);

    return true;
  }
  if (meNow.known) {
    markNoAccess();
  } else {
    markDevApiReachable(false, Math.max(meStatus, 0));
  }

  return false;
}

/**
 * Bring the API on every cluster that has workspaces up to the source this bundle carries.
 *
 * `installDevResources` runs against the cluster the dashboard is on, which is `local`. A
 * downstream cluster's dev-api was therefore only ever written when somebody created a workspace
 * there - so a fix to the server reached it on the next create and not before, and a cluster
 * nobody had added to lately ran whatever it was first given. That is the exact failure
 * `ensure.ts` was written about, one cluster over.
 *
 * Bounded on purpose: only clusters that already have a workspace, which is where an API is doing
 * anything. Each one is a GET of a ConfigMap that usually matches, and `ensureWorkspaceApi` only
 * writes and restarts the pod when it does not.
 *
 * The cluster is put back after each, for the same reason `createWorkspace` does it: `setCluster`
 * writes a module-level base every call in this file reads, and leaving it pointed somewhere else
 * makes every later call address the wrong cluster.
 */
/**
 * Run something once per cluster, with the base pointed at each and put back afterwards.
 *
 * The save-and-restore is the whole point: `setCluster` writes a module-level base that every
 * call in this file reads, so a loop that forgets to put it back leaves the rest of the session
 * addressing whichever cluster it happened to finish on.
 */
/*
 * `perCluster` is gone, and this note is in its place.
 *
 * It visited each cluster with the module's BASE pointed at it, restoring afterwards. The
 * restore was never the problem; the await was. For as long as the work ran, every other read
 * on the page - a poll, an open panel, a terminal's websocket, an exec - addressed whichever
 * cluster was being visited. Both of its callers were in the sidebar's poll, so that window
 * opened every few seconds, and a browser console showed the result: a steady storm of
 * `/k8s/clusters/<downstream>/v1/namespaces/dev-lte-pr-19078` 404s for workspaces on `local`,
 * and execs failing with no reason because the namespace is not there.
 *
 * What is left of it names the cluster to the work (`ensureWorkspaceApi`), which is what
 * `setWorkspaceRunning` has always done. If something needs to act on another cluster, give it a
 * base - do not move everyone else's.
 */

export async function refreshWorkspaceApis(clusters: string[]): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  /*
   * Named, not moved.
   *
   * It runs in the sidebar's poll and holds a long await: a ConfigMap read, a write, a rollout,
   * a ServiceAccount and a ClusterRole, all against a downstream. Through `perCluster` that was
   * the whole page addressing that cluster, every few seconds.
   */
  const wanted = [...new Set(clusters.filter((cluster) => cluster && cluster !== DEFAULT_CLUSTER))];

  if (!wanted.length) {
    return;
  }
  const known = await readClusters().catch(() => null);
  // A list that did not arrive proves nothing, so nothing is skipped when it fails.
  const have: Set<string> | null = known?.data ? new Set(known.data.map((cluster: Json) => String(cluster.id))) : null;

  for (const cluster of wanted) {
    if (have && !have.has(cluster)) {
      continue;
    }
    await ensureWorkspaceApi(cluster).catch(() => {});
  }
}

export function installProblems(): { what: string; why: string }[] {
  return [...installFailures.entries()].map(([what, why]) => ({ what, why }));
}

/** Record one, keyed so a retry that succeeds clears it. */
function noteInstall(what: string, why: string | null) {
  if (why) {
    installFailures.set(what, why);
  } else {
    installFailures.delete(what);
  }
  if (typeof noteInstallStateProblem === 'function') {
    noteInstallStateProblem(what, why);
  }
}

export async function ensureDevNamespace(base = BASE): Promise<void> {
  await ensure('namespaces', null, DEV_SYSTEM_NAMESPACE, {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   { name: DEV_SYSTEM_NAMESPACE },
  }, base);
}

async function ensure(type: string, namespace: string | null, name: string, body: Json, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  const path = namespace ? `${ base }/v1/${ type }/${ namespace }/${ name }` : `${ base }/v1/${ type }/${ name }`;
  const existing = await devFetch(path).catch(() => null);

  if (existing) {
    noteInstall(`${ type }/${ name }`, null);

    return;
  }

  try {
    await devFetch(`${ base }/v1/${ type }`, { method: 'POST', body: JSON.stringify(body) });
    noteInstall(`${ type }/${ name }`, null);
  } catch (e: any) {
    const why = String(e?.message || e);

    /*
     * Someone else got there first, which is success.
     *
     * `product.ts` starts these concurrently and three of them create `dev-system`, so on a fresh
     * cluster two will lose that race every time. Recording a 409 as a problem would mean every
     * clean install reported two failures it did not have.
     */
    noteInstall(`${ type }/${ name }`, /409|already exists|alreadyexists/i.test(why) ? null : why.slice(0, 200));
  }
}

/**
 * The ServiceAccounts, roles and bindings the terminals need.
 *
 * Idempotent and create-if-missing, the way everything else this extension puts in the cluster
 * is, and it swallows its own failures: it runs for every user on every load, including ones
 * with no rights to create RBAC, and an extension that throws here would take the product down
 * for them.
 */
export async function ensureDevRbac(): Promise<void> {
  await ensure('namespaces', null, DEV_SYSTEM_NAMESPACE, {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   { name: DEV_SYSTEM_NAMESPACE },
  });

  // Created empty, and only ever written by a pod pushing a token it already had. It exists up
  // front so that the Role below can name it, which is what lets the Role be about one Secret
  // rather than about all of them.
  await ensure('secrets', DEV_SYSTEM_NAMESPACE, CREDENTIALS_SECRET, {
    apiVersion: 'v1',
    kind:       'Secret',
    metadata:   { namespace: DEV_SYSTEM_NAMESPACE, name: CREDENTIALS_SECRET },
    type:       'Opaque',
  });

  // Nothing ensures the old `github-token` Secret any more. It is what the store replaced, and
  // an extension that recreated it on load would put an empty one back, leaving two places a GitHub
  // token could live for ever. The migration that folded it into the store is gone since C4b: the
  // cluster's copy was folded in and deleted long before (read on 2026-11-15: 404).

  await ensure('rbac.authorization.k8s.io.roles', DEV_SYSTEM_NAMESPACE, CREDENTIALS_SECRET, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'Role',
    metadata:   { namespace: DEV_SYSTEM_NAMESPACE, name: CREDENTIALS_SECRET },
    rules:      [{
      apiGroups:     [''],
      resources:     ['secrets'],
      resourceNames: [CREDENTIALS_SECRET],
      verbs:         ['get', 'update', 'patch'],
    }],
  });

  /*
   * The global terminals' identity, which only exists where there is a dev pod for them to run
   * in. Installed as a Rancher UI extension this page is not served by one, and asking for the
   * account anyway put it in a namespace called `barn` that is not there - a failure Settings
   * reported on every load, about something nothing was going to use.
   *
   * Since multi-user P1.8 (spec S9, S10) the account and its ClusterRole are made but bound to
   * nothing: no `dev-global-terminal` ClusterRoleBinding (namespaces made and deleted, and a shell
   * in any pod, cluster-wide) and no `creds-dev-global-terminal-<namespace>` RoleBinding to the
   * shared Claude login. The grants migration (dev-api/migrate-p1-grants.mjs) deletes the ones an
   * older release made, and a page that made them again would undo it on every load. The ClusterRole
   * stays so that the migration's restore has a role to bind to again.
   */
  if (!DEV_POD_SERVED) {
    return;
  }

  await ensure('serviceaccounts', DEV_POD_NAMESPACE, GLOBAL_SERVICE_ACCOUNT, {
    apiVersion: 'v1',
    kind:       'ServiceAccount',
    metadata:   { namespace: DEV_POD_NAMESPACE, name: GLOBAL_SERVICE_ACCOUNT },
  });

  await ensure('rbac.authorization.k8s.io.clusterroles', null, GLOBAL_SERVICE_ACCOUNT, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    metadata:   { name: GLOBAL_SERVICE_ACCOUNT },
    rules:      [
      // Workspaces are namespaces, so creating and deleting one is creating and deleting a
      // namespace. This is the widest rule here and it is the product's actual job.
      {
        apiGroups: [''], resources: ['namespaces'], verbs: ['get', 'list', 'watch', 'create', 'delete']
      },
      {
        apiGroups: ['apps'],
        resources: ['deployments', 'deployments/scale', 'replicasets'],
        verbs:     ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
      },
      {
        apiGroups: [''],
        resources: ['services', 'configmaps', 'serviceaccounts'],
        verbs:     ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
      },
      {
        apiGroups: [''], resources: ['pods', 'pods/log', 'events'], verbs: ['get', 'list', 'watch']
      },
      // A shell in a workspace, which is a create on the pod's exec subresource rather than
      // anything that reads like "exec".
      {
        apiGroups: [''], resources: ['pods/exec'], verbs: ['create', 'get']
      },
    ],
  });
}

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
 */
export async function saveSecrets(changes: Record<string, string>): Promise<void> {
  if (!Object.keys(changes).length) {
    return;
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
    await devFetch(`${ DEV_API }/me/secrets`, {
      method: 'PATCH', body: JSON.stringify({ data: Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value === '' ? null : value])) }),
    });
    forgetSecretStore();

    return;
  } catch (e: Json) {
    if (e?.status !== 404 && e?.status !== 405) {
      forgetSecretStore();
      throw e;
    }
  }
  await saveSecretsViaSteve(changes);

  // Again, because a read that started during the write above would have cached what it replaced.
  forgetSecretStore();
}

/**
 * The store written through Steve, as before C4b: read, merge the keys that changed, replace or create. The local
 * cluster, never BASE: the store is one per-user Secret on this Rancher's own cluster, and writing it wherever BASE
 * happened to point would strand it.
 */
async function saveSecretsViaSteve(changes: Record<string, string>): Promise<void> {
  const owner = await personDocOwner('secrets', 'dev-secrets-');
  const name = `dev-secrets-${ owner }`;
  uiAggRetries = 0;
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
 * The workspace API: one service, for everything that is not a person.
 *
 * A page cannot be the only way to make a workspace. An action that has just been told to fix
 * something has no browser and no Rancher session, and it should not need either: see
 * WORKSPACE_API_FILES, which is the service, and this, which puts it in the cluster.
 *
 * One for everybody rather than one each, because it is infrastructure rather than somebody's:
 * what it holds is the templates, and what it makes is a namespace. The rights that needs are
 * cluster-scoped, which is the reason it is a service at all and not something the page does.
 */
const API_NAME = 'dev-api';
const API_PORT = 8080;

/**
 * Create the service if it is not there, and keep its script and its templates current.
 *
 * Quiet, like everything else this extension puts in the cluster: it runs on load for every user
 * including ones who cannot create any of it, and a page that threw here would be a page that
 * never rendered for them.
 */
/*
 * Where the agent pod keeps its workspace on the node (NODE_AGENT, node-folders.mjs, which agent.ts
 * mounts too), and where this API mounts it. The API serves nothing from it but files a comment names.
 */
export const AGENT_WORKSPACE_MOUNT = '/agent-workspace';

/**
 * Where every workspace keeps its /workspace on the node (the rancher-dev App's hostPath, one
 * directory per workspace), and where the API mounts the lot. A review agent's evidence is
 * under `<workspace>/artifacts`, and the API serves a comment's attachment from there.
 */
export const WORKSPACES_HOST_PATH = '/var/lib/rancher/dev-workspaces';
export const WORKSPACES_MOUNT = '/dev-workspaces';

/** gzip, then base64, in the browser: what a ConfigMap can carry a megabyte of skills as. */
async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return btoa(binary);
}

/**
 * This extension's own version, as the ConfigMaps it owns record it.
 *
 * `require` rather than an import because that is how index.ts already reads it, and because the
 * JSON has to survive the UMD build.
 */
export const OUR_VERSION = String((require('./package.json') as { version?: string }).version || '0.0.0');

/** Whether `a` is a later release than `b`. Three numbers; anything unparsable sorts as 0. */
/** The release that wrote a ConfigMap, as a label so it can be read without the data. */
export const VERSION_LABEL = 'dev.rancher.io/version';

/** What a page load read of the release pin (release-pin.mjs): `state` is `pin`, `none` or `unreadable`. */
export interface ReleasePin {
  state: 'pin' | 'none' | 'unreadable';
  pin: string;
  reason: string;
  at: string;
  why: string;
}

/*
 * The release pin, read once a page load and shared by every installer that orders by version (agents/docs/live-dev/plan.md
 * §9, "Phase 5a, as built"). Once, because the installers run in one pass on load and their answers must agree: two
 * reads could straddle the owner's write of the pin, and half an install would follow each. A pin set or cleared
 * after the read is seen by the next load, which is when the installers run again anyway.
 */
let releasePinRead: Promise<ReleasePin> | null = null;
let releasePinKnown: ReleasePin | null = null;
/** The installers the pin kept from writing on this load, each named once, for Settings and `__devCalls.pin()`. */
const releasePinSkips = new Set<string>();

/**
 * The pin as this load read it, from `dev-system/dev-release` on the local cluster, whichever cluster an installer is
 * writing to: a release is installed everywhere by the same tabs, so one pin holds them all. Read as the person,
 * through Steve. A missing ConfigMap is no pin; one that cannot be read is no pin too, and said in the product's log,
 * since a person who set a pin would otherwise see it hold nothing with no reason anywhere.
 */
export function releasePin(): Promise<ReleasePin> {
  if (!releasePinRead) {
    const began = Date.now();

    releasePinRead = devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/configmaps/${ RELEASE_PIN_NAMESPACE }/${ RELEASE_PIN_NAME }`)
      .then((configMap) => releasePinOf(configMap) as ReleasePin, (e: Error) => releasePinUnread(e) as ReleasePin)
      .then((pin) => {
        releasePinKnown = pin;
        if (pin.state === 'unreadable' || releasePinStops(pin, OUR_VERSION)) {
          note('release pin', releasePinLine(pin, OUR_VERSION));
        } else {
          log.record({
            source: 'release pin', key: `${ RELEASE_PIN_NAMESPACE }/${ RELEASE_PIN_NAME }`, ms: Date.now() - began, outcome: 'read', detail: releasePinLine(pin, OUR_VERSION),
          });
        }

        return pin;
      });
  }

  return releasePinRead;
}

/**
 * Whether the release pin keeps an installer from writing, asked by every installer that orders by version before it
 * writes anything (tests/livedev-phase5a.test.mjs holds the list): true when the pin names a release that is not this
 * tab's. Then the installer writes nothing, not even an object that is missing, because what is there is the pinned
 * release's and this tab's would be another's; `what` is said once in the product's log and kept for Settings. No pin,
 * or a pin naming this tab's own release, is false: today's rule, by version.
 */
export async function installPinned(what: string): Promise<boolean> {
  const pin = await releasePin();

  if (!releasePinStops(pin, OUR_VERSION)) {
    return false;
  }
  if (!releasePinSkips.has(what)) {
    releasePinSkips.add(what);
    note('release pin', `${ what }: pinned to ${ pin.pin }, so this tab (${ OUR_VERSION }) wrote nothing`);
  }

  return true;
}

/** The installers the pin kept from writing on this load, in the order they asked. */
export function pinnedInstalls(): string[] {
  return [...releasePinSkips];
}

/**
 * Read the pin again before the installers run again on this load: the page itself has just cleared it (an update
 * made on Rancher's Extensions page while updates were paused, release-updates.ts), so what it skipped can be written.
 */
export function forgetReleasePin(): void {
  releasePinRead = null;
  releasePinKnown = null;
  releasePinSkips.clear();
}

/**
 * Whether this load's pin names this tab's own release (live dev's Phase 5c, plan §9): then an installer writes over a
 * *later* release's stamp, which the version order would otherwise leave, since a pin on this release is a rollback to
 * it. Asked after installPinned, which has read the pin; every other tab writes nothing while a pin is set.
 */
export function pinnedHere(): boolean {
  return releasePinHere(releasePinKnown, OUR_VERSION);
}

// `window.__devCalls.pin()`: what this load read of the pin and what it held back, for a check to read without a page.
setReleasePinProbe(() => ({
  release: OUR_VERSION, read: releasePinKnown, stops: releasePinStops(releasePinKnown, OUR_VERSION), skipped: pinnedInstalls(),
}));

/**
 * Stamped on the API's pod template to roll it, in place of deleting its pod.
 *
 * On the template rather than on the Deployment: changing the template is what makes a new
 * ReplicaSet, and a new ReplicaSet is what makes Kubernetes do the replacing. An annotation on
 * the Deployment's own metadata changes nothing about the pods.
 */
const RESTART_ANNOTATION = 'dev.rancher.io/restarted-at';

/**
 * Stamped on a service's pod template beside the restart: the release whose source its pods were rolled onto.
 *
 * The roll used to follow the write alone, so a tab closed between writing a service's source and rolling onto it left
 * the source's stamp current and the pods on the old code for good: every later page found the stamp its own, wrote
 * nothing, and so rolled nothing (multi-user phase 2's N=15, dev-api on 0.3.10014's code under 0.3.10015's source). Now
 * a page that finds its own release's source rolls whenever this says the pods were not rolled onto it
 * (`rollOntoSource`), so any later page finishes an interrupted roll, and one that matches never rolls again.
 */
const SOURCE_ANNOTATION = 'dev.rancher.io/source-version';

/** The services whose source ConfigMap holds this release's source after this load's `ensureSourceConfigMap`, by `sourceKey`. */
const sourcesHeld = new Set<string>();

/** One service's source on one cluster: the installers run for each cluster in turn, so the name alone is not enough. */
function sourceKey(base: string, namespace: string, name: string): string {
  return `${ base } ${ namespace }/${ name }`;
}

/**
 * Put the API on its new script without a gap in service.
 *
 * This used to delete the pod. With one replica that means the Service has no endpoints at all
 * until a new pod is scheduled, pulls, starts node, and passes a readiness probe that runs every
 * ten seconds - about twenty seconds in which every call the dashboard makes answers 503. It
 * happened on every release, and the whole page is built out of those calls.
 *
 * A rolling update has the same effect and no gap: the new pod is created first, and the old one
 * is not touched until the new one is Ready, so the Service always has somewhere to send a
 * request. The strategy is set in the same patch and not left to the default, which is 25% of one
 * replica - that rounds to maxUnavailable 0 and maxSurge 1 and happens to be exactly right, but
 * it is right by arithmetic nobody should have to redo, and a Deployment created before this with
 * any other strategy would not be.
 *
 * Two of this API running for those few seconds is a thing the design already allows for. It
 * cannot assume one writer in any case - `replicas: 1` is not a lock, and the conversation
 * watcher's documents are written to be idempotent for precisely this.
 *
 * Best effort, and nothing else is tried when it fails: the next page rolls it (rollOntoSource), so
 * the old script runs until then, not until somebody notices. It used to fall back on deleting the
 * pods, and the list it deleted from was every pod in the namespace (see rollDeployment).
 */
async function rollWorkspaceApi(namespace: string, base = BASE): Promise<void> {
  await rollDeployment(namespace, API_NAME, base);
}

/** The roll above, for any Deployment this page runs from a source ConfigMap: dev-api's, external-services-api's. */
async function rollDeployment(namespace: string, name: string, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  const rolled = await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({
      spec: {
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: { metadata: { annotations: { [RESTART_ANNOTATION]: new Date().toISOString(), [SOURCE_ANNOTATION]: OUR_VERSION } } },
      },
    }),
  }).then(() => true).catch((e: Json) => (Number(e?.status) === 404 ? null : false));

  if (rolled) {
    // The one moment "Updating cluster services" is true; the readiness reads clear it when the roll is done.
    // Only on the local cluster, whose rows those reads are.
    if (base === clusterBase(DEFAULT_CLUSTER)) {
      markInstallWriting(name);
      verifyInstallNow();
    }

    return;
  }
  /*
   * Not rolled, and nothing else is tried: no pod is deleted. A page whose PATCH is refused may not restart the
   * service, and should not reach for another way to. It used to delete the pods Steve listed for `app=<name>`, but
   * Steve ignores labelSelector and answers with every pod in the namespace, so a failed roll deleted them all,
   * the shared browser's among them (multi-user phase 2, N=16). The next page finishes the roll: the template still
   * lacks this release's SOURCE_ANNOTATION, which rollOntoSource reads. None there yet (404) is no failure: `ensure`
   * makes it, on the source as it is now.
   */
  if (rolled === false) {
    note('install', `${ name } was not rolled onto ${ OUR_VERSION }; the next page tries again`);
  }
}

/**
 * Finish a roll a closed tab left undone: when this load wrote nothing but the source holds this release's, roll the
 * service unless its pod template says its pods were rolled onto this release (`SOURCE_ANNOTATION`). Ordered by version
 * as ensureRules is: a later release's roll is left alone unless the release pin names this release, and a pin naming
 * another release holds the source back before it is ever counted as held.
 */
async function rollOntoSource(namespace: string, name: string, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live' || !sourcesHeld.has(sourceKey(base, namespace, name))) {
    return;
  }
  // Held means the source's own pin let it be, so this is the same answer, asked as every version-ordered installer asks.
  if (await installPinned(`configmaps/${ name }`)) {
    return;
  }
  const live = await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }?exclude=spec.template.spec&exclude=status&exclude=metadata.managedFields`).catch(() => null);
  const rolledFor = String(live?.spec?.template?.metadata?.annotations?.[SOURCE_ANNOTATION] || '');

  // None yet (`ensure` makes it, marked), this release's already, or a later release's.
  if (!live || rolledFor === OUR_VERSION || (rolledFor && laterThan(rolledFor, OUR_VERSION) && !pinnedHere())) {
    return;
  }
  await rollDeployment(namespace, name, base);
}

/**
 * The pod template annotations a service's Deployment is made with: its pods start on the source this load holds, so
 * they are marked as rolled onto it (`rollOntoSource`). None when it holds none, so nothing is said that is not so.
 */
function sourceAnnotations(base: string, namespace: string, name: string): Record<string, string> | undefined {
  return sourcesHeld.has(sourceKey(base, namespace, name)) ? { [SOURCE_ANNOTATION]: OUR_VERSION } : undefined;
}

export function laterThan(a: string, b: string): boolean {
  const left = String(a || '').split('.').map((n) => Number(n) || 0);
  const right = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) > (right[i] || 0);
    }
  }

  return false;
}

/**
 * Bring an existing dev-api Deployment's mounts up to this release's: the workspaces mount back to read-write, and
 * since multi-user phase 2 the people's homes (`users`, node-folders.mjs).
 *
 * `ensure` returns the moment an object exists and never updates it, which is the right
 * behaviour for everything it creates except this: the live Deployment then stays whatever this
 * extension rendered on the day the cluster was first set up, and every later change to the spec
 * reaches a fresh install and nothing else - silently, because the ConfigMap and the pod both
 * update around it and the Deployment looks current.
 *
 * It cost an afternoon and an agent. The review store moved onto the disk, the mount here
 * dropped `readOnly` so this service could write it, the new server shipped, the pod rolled -
 * and an agent trying to file its review comments got `EROFS` on every write, with the service
 * reading those same files perfectly well, because reading is all a read-only mount refuses to
 * stop.
 *
 * Narrow on purpose. It changes these mounts on this one Deployment rather than reconciling
 * the whole pod spec: a general "make the live object match" here would also undo anything
 * somebody had deliberately changed on it, and that is a bigger promise than this needs to make.
 * So the homes are only ever added, and a merge patch replaces a list whole, so the live
 * containers and volumes are sent back with only those fields altered. The live object's
 * resourceVersion goes with them: a change made since the read (an administrator's env var)
 * turns this into a 409, and the next load tries again, rather than being sent back without it.
 */
async function reconcileApiMounts(namespace: string, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  const url = `${ base }/v1/apps.deployments/${ namespace }/${ API_NAME }`;
  const live = await devFetch(url).catch(() => null);
  const pod = live?.spec?.template?.spec;
  const mounts = pod?.containers?.[0]?.volumeMounts;

  if (!Array.isArray(mounts)) {
    return;
  }
  const readOnly = mounts.some((m: Json) => m?.name === 'workspaces' && m?.readOnly);
  const users = nodeUsersMissing(pod);

  if (!readOnly && !users) {
    return;
  }
  const [container, ...others] = users?.containers || pod.containers;
  const writable = { ...container, volumeMounts: container.volumeMounts.map((m: Json) => (m?.name === 'workspaces' ? { ...m, readOnly: false } : m)) };
  const what = `apps.deployments/${ API_NAME } mounts`;

  await devFetch(url, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({
      metadata: { resourceVersion: live.metadata?.resourceVersion },
      spec:     { template: { spec: { containers: [writable, ...others], ...(users ? { volumes: users.volumes } : {}) } } },
    }),
  }).then(() => {
    noteInstall(what, null);
    // The template changed, so dev-api is rolling: "Updating cluster services" until the readiness reads see it done.
    if (base === clusterBase(DEFAULT_CLUSTER)) {
      markInstallWriting(API_NAME);
      verifyInstallNow();
    }
  }).catch((e: Json) => {
    const why = String(e?.message || e);

    noteInstall(what, /409/.test(why) ? null : why.slice(0, 200));
  });
}

/** The standing owner R1 and earlier read on dev-api's `api` container, which multi-user R2 takes away (pm B4). */
const SECRET_OWNER_ENV = 'DEV_SECRET_OWNER';

/**
 * Take DEV_SECRET_OWNER off the live dev-api Deployment's `api` container when it is there (multi-user R2, P2.15, pm
 * B4): R2 reads only each person's own store, and /system/health names the env while it remains. A strategic merge
 * with `$patch: delete`, as Setup's owner chooser sent before R2, through the Kubernetes API (Steve
 * takes no strategic merge); it rolls dev-api once. Ordered by version as ensureRules is, by the release whose source
 * dev-api runs (its ConfigMap's stamp): a later release's is left to that release unless the pin names this one, and a
 * pin naming another release writes nothing. Only the local cluster's dev-api: nothing set it anywhere else.
 */
async function dropSecretOwnerEnv(namespace: string, base = BASE): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  // Only the local dev-api ever had it: Setup's chooser named the local cluster.
  if (base !== clusterBase(DEFAULT_CLUSTER)) {
    return;
  }
  if (await installPinned(`apps.deployments/${ API_NAME } env`)) {
    return;
  }
  const live = await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ API_NAME }`).catch(() => null);
  const env = (live?.spec?.template?.spec?.containers || []).find((c: Json) => c?.name === 'api')?.env;

  if (!Array.isArray(env) || !env.some((e: Json) => e?.name === SECRET_OWNER_ENV)) {
    return;
  }
  const source = await devFetch(`${ base }/v1/configmaps/${ namespace }/${ API_NAME }?exclude=data&exclude=metadata.annotations`).catch(() => null);
  const stamped = String(source?.metadata?.labels?.[VERSION_LABEL] || '');

  if (stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere()) {
    return;
  }
  const what = `apps.deployments/${ API_NAME } env`;

  await devFetch(`${ base }/apis/apps/v1/namespaces/${ namespace }/deployments/${ API_NAME }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
    body:    JSON.stringify({ spec: { template: { spec: { containers: [{ name: 'api', env: [{ name: SECRET_OWNER_ENV, $patch: 'delete' }] }] } } } }),
  }).then(() => {
    noteInstall(what, null);
    markInstallWriting(API_NAME);
    verifyInstallNow();
  }).catch((e: Json) => {
    noteInstall(what, String(e?.message || e).slice(0, 200));
  });
}

/**
 * A service's source ConfigMap, written when this release's source differs, and whether it was: the
 * caller rolls its Deployment only on `true`, since a write that failed left the old source in
 * place and rolling onto it again is a restart for nothing (0.3.766's source was over the 1 MiB
 * Rancher's proxy accepts and did exactly that, on every load, silently).
 *
 * dev-api's lessons, kept in one place for every service the page installs: a cheap read of the
 * version label first; a later release's source is never overwritten by an older tab; the keys are
 * compared one by one; the version is stamped as a label as well as a key; and kubectl's
 * `last-applied-configuration` annotation is dropped rather than carried forward.
 */
/**
 * The services whose source this load rewrote with the same code (only the version stamp moved), for Settings → Dev
 * version: "No change needed" instead of a restart that never happened (P5's re-grade).
 */
const sourcesStampedOnly = new Set<string>();

export function stampedOnlySources(): string[] {
  return [...sourcesStampedOnly];
}

/**
 * Whether this release leaves a service's code as it was (only its version stamp moves), read before its source is
 * written: once per release on the first page of it, a slim read otherwise.
 */
async function noteStampedOnly(base: string, namespace: string, name: string, code: Record<string, string>): Promise<void> {
  const url = `${ base }/v1/configmaps/${ namespace }/${ name }`;
  const slim = await devFetch(`${ url }?exclude=data&exclude=metadata.annotations`).catch(() => null);
  const stamped = String(slim?.metadata?.labels?.[VERSION_LABEL] || '');

  // Read only: a tab older than the stamp compares too, and only ever adds a note to this page's own view.
  if (!slim || !stamped || stamped === OUR_VERSION) {
    return;
  }
  const existing = await devFetch(url).catch(() => null);

  if (existing && Object.keys(code).every((key) => (existing.data || {})[key] === code[key])) {
    sourcesStampedOnly.add(name);
  }
}

async function ensureSourceConfigMap(base: string, namespace: string, name: string, labels: Record<string, string>, data: Record<string, string>): Promise<boolean> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return false;
  }
  // The release pin (release-pin.mjs): one naming another release leaves the source as it is, a missing one too.
  if (await installPinned(`configmaps/${ name }`)) {
    return false;
  }

  const url = `${ base }/v1/configmaps/${ namespace }/${ name }`;
  /*
   * The cheap read first, because this runs on every page load of every tab.
   *
   * dev-api's ConfigMap carries `server.mjs` and the gzipped agent seed, and the whole object came
   * to 489KB over the wire - 276KB of `data` and, absurdly, a 204KB
   * `kubectl.kubernetes.io/last-applied-configuration` annotation holding a second copy of the
   * same thing. Measured on a dashboard load: this one object fetched twice, about a megabyte,
   * before the page had drawn. Off a local network that is most of a second on its own.
   *
   * None of it is needed to answer the only question asked first - whose release wrote this.
   * So the version is a label as well as a data key, and labels survive both excludes: the
   * same read is 3.4KB. The full object is fetched only when this tab is actually the one that
   * has to write, which in the steady state is never.
   */
  const slim = await devFetch(`${ url }?exclude=data&exclude=metadata.annotations`).catch(() => null);
  const stamped = String(slim?.metadata?.labels?.[VERSION_LABEL] || '');

  // Same release wrote it: the bundle is the same bundle, so the content is the same content.
  // Comparing it key by key meant pulling all 489KB to prove nothing had changed.
  if (slim && stamped === OUR_VERSION) {
    sourcesHeld.add(sourceKey(base, namespace, name));

    return false;
  }
  // A later release wrote it; see the note below. Decided here, off the slim read, so an older
  // tab costs 3.4KB per load rather than a megabyte. Unless the pin names this release (Phase 5c):
  // then this tab is the rollback, and puts its own source back over the later one.
  if (slim && stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere()) {
    return false;
  }

  const existing = slim ? await devFetch(url).catch(() => null) : null;

  if (!existing) {
    await devFetch(`${ base }/v1/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name, labels: { ...labels, [VERSION_LABEL]: OUR_VERSION } }, data,
      }),
    }).then(() => sourcesHeld.add(sourceKey(base, namespace, name))).catch(() => null);

    return false;
  }
  if (laterThan(String((existing.data || {}).version || ''), OUR_VERSION) && !pinnedHere()) {
    /*
     * A newer release wrote this; leave it alone (unless the pin names this release: see above).
     *
     * Every open tab runs `ensureWorkspaceApi` on load, with the `server.mjs` ITS bundle was
     * built from - so a tab still on an older release would rewrite what a newer one had just
     * put there and delete the pod to pick it up. Two versions open at once is not an edge
     * case, it is what happens for as long as somebody leaves a tab open across a release, and
     * the result is dev-api rolling every few minutes for ever. Measured: a pod created, killed
     * three minutes later, and replaced, over and over - which is a 500 from `my-work` whenever
     * a request lands in the gap, a workspace page that says its pod is not answering, and a
     * conversation that takes an age to start.
     *
     * The version is the one thing here that is ordered, so it decides. An older tab now reads
     * what is there, sees a later release, and changes nothing; it still talks to the service,
     * which is a newer API serving the same routes.
     */
    return false;
  }
  const changed = Object.keys(data).some((key) => (existing.data || {})[key] !== data[key]) || Object.keys(existing.data || {}).some((key) => !(key in data));

  // Under a pin naming this release, a later release's stamp over this release's own keys is put right too: the label
  // is what the runner's checks and every other tab read, and nothing else would ever move it back.
  if (changed || (pinnedHere() && laterThan(stamped, OUR_VERSION))) {
    // Key by key: the apiserver hands the keys back sorted, so comparing the two objects as
    // JSON said "changed" on every load - and deleted the pod every time, which is where the
    // minute of "no endpoints available" after every dashboard load came from.
    // Stamped with the label the slim read above looks for, and stripped of the
    // `last-applied-configuration` annotation: kubectl wrote that once and every PUT since has
    // carried it forward, so the object has been storing a 204KB copy of itself in its own
    // metadata - paid for on every read, and twice over in etcd.
    const metadata = { ...existing.metadata, labels: { ...(existing.metadata?.labels || {}), ...labels, [VERSION_LABEL]: OUR_VERSION } };

    delete (metadata.annotations || {})['kubectl.kubernetes.io/last-applied-configuration'];
    // Held once written, the label alone included (rollOntoSource sees to the pods); taken back if the write fails.
    sourcesHeld.add(sourceKey(base, namespace, name));
    const written = await devFetch(url, { method: 'PUT', body: JSON.stringify({ ...existing, metadata, data }) }).then(() => true).catch((e: Error) => {
      sourcesHeld.delete(sourceKey(base, namespace, name));
      // Said, and nothing rolled: a write that failed left the old source in place, and rolling
      // dev-api onto it again on every load is a restart a page for nothing. 0.3.766's source
      // was over the 1 MiB Rancher's proxy accepts and did exactly that, silently.
      console.error(`[dev] ${ name }'s source for ${ OUR_VERSION } could not be written, so ${ name } was left as it is: ${ e?.message || e }`); // eslint-disable-line no-console

      return false;
    });

    // The label alone put right is no new source, so nothing is rolled for it.
    return written && changed;
  }

  return false;
}

export async function ensureWorkspaceApi(cluster = ''): Promise<void> {
  const namespace = DEV_SYSTEM_NAMESPACE;
  const labels = { app: API_NAME };
  /*
   * Named, not taken from BASE.
   *
   * This runs in the same sidebar poll, through `perCluster`, which moves the module's BASE and
   * awaits. This function is the longest await in that loop: a ConfigMap read, a write, a
   * rollout, a ServiceAccount and a ClusterRole. For all of it the whole page was addressing
   * whichever downstream cluster was being visited, every few seconds.
   */
  const base = cluster ? clusterBase(cluster) : BASE;
  // The two writers, bound to that base once rather than threaded through every call below -
  // these are multi-line object literals and a trailing argument on each is a worse diff than
  // two names that say where the writes go.
  const ensureApi = (type: string, ns: string | null, name: string, body: Json) => ensure(type, ns, name, body, base);
  const ensureApiRules = (type: string, name: string, body: Json) => ensureRules(type, name, body, base);

  // Before anything is written into it; see ensureDevNamespace.
  await ensureDevNamespace(base);

  // external-services-api first: since step B1 the dev-api this page may be about to roll onto its
  // new source calls it for everything GitHub, so it is installed - and rolled when its source
  // changed - before dev-api is. dev-api waits out the seconds between the two (external-services.mjs).
  await ensureExternalServicesApi(cluster).catch(() => undefined);

  /*
   * Step 12: the Lease that says which dev-api process is the one writer, `dev-api-holder` in
   * dev-system (dev-api/holder-lease.mjs). Read and renewed by name; created once, which a rule cannot
   * name, since the apiserver authorizes a create before the object has a name. A Role in dev-system
   * rather than a rule in the ClusterRole below, so the right reaches that one namespace. Written
   * before the source and its roll, so the pod a release starts finds it on its first look. The
   * `edit` binding below grants leases too, for another reason; this says what dev-api does, as the
   * ClusterRole's watch rules do. The keys in the order the apiserver hands them back, as there.
   */
  await ensureApiRules('rbac.authorization.k8s.io.roles', `${ namespace }/${ API_NAME }`, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'Role',
    metadata:   { namespace, name: API_NAME, labels },
    rules:      [
      {
        apiGroups: ['coordination.k8s.io'], resourceNames: [HOLDER_LEASE_NAME], resources: ['leases'], verbs: ['get', 'update']
      },
      { apiGroups: ['coordination.k8s.io'], resources: ['leases'], verbs: ['create'] },
    ],
  });
  await ensureApi('rbac.authorization.k8s.io.rolebindings', namespace, API_NAME, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'RoleBinding',
    metadata:   { namespace, name: API_NAME, labels },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: API_NAME },
    subjects:   [{ kind: 'ServiceAccount', name: API_NAME, namespace }],
  });

  /*
   * Live dev, Phase 3 (decision A): the live UIPlugin, `dev-extension-live` in cattle-ui-plugin-system, is made by a
   * person's tab (live-feed.ts), and dev-api only moves it to a new binding and deletes it when the slot goes,
   * which its sweep must be able to do with no page open. So dev-api gets get, patch and delete on that one name
   * (live-plugin.mjs's LIVE_PLUGIN_RULES), and no create: a create cannot be narrowed by name, and would let its
   * account put a script into every Rancher page. Only on the local cluster, where the slot and Rancher's
   * extensions are; a downstream has neither.
   */
  if (!cluster || cluster === DEFAULT_CLUSTER) {
    await ensureApiRules('rbac.authorization.k8s.io.roles', `${ LIVE_PLUGIN_NAMESPACE }/${ API_NAME }`, {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'Role',
      metadata:   { namespace: LIVE_PLUGIN_NAMESPACE, name: API_NAME, labels },
      rules:      LIVE_PLUGIN_RULES,
    });
    await ensureApi('rbac.authorization.k8s.io.rolebindings', LIVE_PLUGIN_NAMESPACE, API_NAME, {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'RoleBinding',
      metadata:   { namespace: LIVE_PLUGIN_NAMESPACE, name: API_NAME, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: API_NAME },
      subjects:   [{ kind: 'ServiceAccount', name: API_NAME, namespace }],
    });
  }

  // The script, rewritten whenever it differs, so an edit in this repo reaches a service that
  // already exists. It carries no templates of its own any more: those are Apps Plus apps, which
  // it reads from the cluster when asked. The one seed file this extension ships rides along
  // (CLAUDE.dev.md); the API adds the rest from the private repository and serves the whole seed to
  // a workspace as one document (see workspace-tools.ts for why not exec). Gzipped because it always
  // was; it is small now.
  //
  // The script is two keys since it went behind a loader: `server.mjs`, which the Deployment runs and
  // which only unpacks `server.mjs.gz.b64` (workspace-api.ts). Both are in every write, and the
  // comparison below counts a key that is missing on either side as a change. So a ConfigMap an older
  // release wrote, the whole server in `server.mjs` and no payload, is rewritten whole by this tab;
  // and a tab from before the loader leaves this release's ConfigMap alone, because its version is the
  // later one. Either way `server.mjs` and its payload come from one release.
  const data = { ...WORKSPACE_API_FILES, 'seed.json.gz.b64': await gzipBase64(JSON.stringify(AGENT_SEED)), version: OUR_VERSION };

  // node read the old script at start, so the pod has to be replaced for the new one to be run; the
  // replacement mounts the ConfigMap as it is now. Rolled rather than deleted, so the Service is
  // never without an endpoint - see `rollWorkspaceApi` - and only when the write landed: see
  // ensureSourceConfigMap. Quiet like the rest; a user who may not do this changes nothing.
  if (await ensureSourceConfigMap(base, namespace, API_NAME, labels, data)) {
    await rollWorkspaceApi(namespace, base);
  } else {
    await rollOntoSource(namespace, API_NAME, base);
  }

  await ensureApi('serviceaccounts', namespace, API_NAME, {
    apiVersion: 'v1', kind: 'ServiceAccount', metadata: { namespace, name: API_NAME },
  });

  // Cluster-scoped, because a workspace is a namespace and nothing namespaced can make one. The
  // verbs are the ones it uses and no others. It now finishes a workspace's teardown - the
  // reconciler in server.mjs - so it may delete the namespace of a workspace whose Installation
  // is already gone, and the credentials binding that went with it; deleting the Installation
  // itself, the act that starts a teardown, stays a thing a person does from the page.
  await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    metadata:   { name: API_NAME },
    rules:      [
      // Templates are Apps Plus apps and a workspace is an Installation of one, so this is what
      // the API reads and writes. The objects an App renders are Fleet's to make, not the API's.
      // `watch` since step 11: an App's definition changing is what renders its Installations again.
      {
        apiGroups: ['appsplus.io'], resources: ['apps'], verbs: ['get', 'list', 'watch']
      },
      {
        // `patch` to take the cleanup finalizer off once an Installation's Bundles are gone
        // (finishDeletes in server.mjs). apps-plus-api did that until Extension Studio went; it
        // ran on Studio's cluster-admin account, so nobody noticed this role could not. `watch`
        // since step 10: the Installations are listed once and watched (dev-api/informer.mjs), and
        // this is the one watched kind no other binding of dev-api's grants. Step 17's one backfill
        // of identity labels is a merge patch of labels, under the same `patch`: nothing was added.
        apiGroups: ['appsplus.io'], resources: ['appinstances'], verbs: ['get', 'list', 'watch', 'create', 'delete', 'patch']
      },
      // The review store: a ConfigMap per pull request in dev-system, which the API reads and
      // writes for the agents and the browser both. And the GitHub token, which is in the
      // per-person secret store beside it: the API acts on GitHub as the one person this
      // Rancher's harness belongs to. `watch` (step 10) for the `dev-terminal` ConfigMaps, the
      // automation definitions and the downstream state, which it watches rather than lists. The
      // `edit` binding below grants the same for namespaced objects, but for a different reason; this
      // role says what dev-api does, so a change to that binding cannot quietly stop a watch.
      {
        apiGroups: [''], resources: ['configmaps'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete']
      },
      { apiGroups: [''], resources: ['secrets'], verbs: ['get', 'list'] },
      // Its token for external-services-api, which it calls for everything GitHub since step B1:
      // minted for that service's audience from its own account and no other (TokenRequest), so
      // the token it sends there is no use against the apiserver (dev-api/external-services.mjs).
      // The keys in the order the apiserver hands them back (alphabetical), as every rule here is,
      // so ensureRules' comparison does not see a change on every load.
      {
        apiGroups: [''], resourceNames: [API_NAME], resources: ['serviceaccounts/token'], verbs: ['create']
      },
      // Since step C3, whose token comes beside an `x-dev-caller` header: a TokenReview, so the person
      // is believed only from ui-aggregator-api's account (dev-api/caller-identity.mjs).
      { apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] },
      // The route guard's administrator check (multi-user P1.1, dev-api/caller-class.mjs): whether a person, or a
      // workspace's owner, may do `*` on `*`.
      { apiGroups: ['authorization.k8s.io'], resources: ['subjectaccessreviews'], verbs: ['create'] },
      // Which Rancher user, group or global role binding a workspace's owner or access check names.
      { apiGroups: ['management.cattle.io'], resources: ['users', 'groups', 'globalrolebindings'], verbs: ['get', 'list'] },
      // Multi-user Phase 5: per-person Rancher projects (with manage-namespaces and updatepsa for the namespace webhook) and Workbench project role bindings (P5.1, P5.3).
      {
        apiGroups: ['management.cattle.io'], resources: ['projects'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete', 'manage-namespaces', 'updatepsa']
      },
      {
        apiGroups: ['management.cattle.io'], resources: ['projectroletemplatebindings'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']
      },
      // Multi-user Phase 5 (P5.2, S15): per-workspace PV/PVC tree volumes.
      {
        apiGroups: [''], resources: ['persistentvolumes', 'persistentvolumeclaims'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']
      },
      // delete + patch: the teardown reconciler removes a `dev-<name>` namespace whose
      // Installation is gone, and strips a workspace label stranded on a shared namespace. `watch`
      // for the workspace and tool namespaces (step 10).
      {
        apiGroups: [''], resources: ['namespaces'], verbs: ['get', 'list', 'watch', 'create', 'delete', 'patch']
      },
      {
        apiGroups: [''], resources: ['serviceaccounts', 'configmaps', 'secrets'], verbs: ['get', 'create']
      },
      // A leased workspace's tools are rendered by this API rather than by Fleet, because an
      // agent starts one while nobody has a dashboard open and Apps Plus's renderer lives in a
      // browser. So it creates and updates the objects a tool is made of - a namespace, a
      // Deployment, a Service, a ConfigMap - and reads the pods back to say whether the tool is
      // answering yet. Deleting is by namespace (above), which takes the rest with it.
      {
        apiGroups: [''], resources: ['services'], verbs: ['get', 'list', 'create', 'patch']
      },
      // Multi-user P1.10 (spec S11): the NetworkPolicies in front of the agent pod, the shared browser and each
      // tool, which dev-api writes from who owns what (dev-api/network-policies.mjs), and deletes again when a
      // probe through the service proxy stops answering. Only ones it labeled; a rule cannot say so.
      {
        apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']
      },
      // `watch` for the workspace pods the registrar reads (step 10).
      { apiGroups: [''], resources: ['pods', 'pods/log'], verbs: ['get', 'list', 'watch'] },
      /*
       * One exec, into one pod: `sessions.sh states-all` in the agent pod, on the watcher's timer.
       * It is the only thing this service needs that cannot be answered from the apiserver or from
       * its own mount - a tmux server is per user and answers only to a process inside its own pod,
       * so whether a conversation's pane is alive is a question only a command in there can ask.
       *
       * This role did not have it. There is a `pods/exec` rule further up this file and it belongs
       * to `dev-global-terminal`, the account the browser's terminals run as - so granting it there
       * granted it to nothing that runs in this pod. Worth saying because the failure is silent:
       * `podExec` reads channel 1 and discards the apiserver's status frame, so a 403 arrives as an
       * empty string and reads exactly like a pod holding no conversations.
       *
       * `resourceNames` cannot narrow it, because a pod's name changes on every roll. What keeps it
       * honest is that the watcher's argv is a literal in server.mjs and no route takes a command
       * from a caller. Nothing must ever make that untrue.
       */
      { apiGroups: [''], resources: ['pods/exec'], verbs: ['create', 'get'] },
      // `watch` for the workspace Deployments the registrar reads (step 10).
      {
        apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list', 'watch', 'create', 'patch']
      },
      // list + delete: the teardown reconciler finds and removes the credentials binding a
      // deleted workspace leaves in dev-system.
      {
        apiGroups: ['rbac.authorization.k8s.io'], resources: ['rolebindings'], verbs: ['get', 'list', 'create', 'delete']
      },
      // A person's private namespace (dev-api/person-namespace.mjs, multi-user P1.6 and phase 2's 2.1): its two reader
      // Roles and their bindings, made, and put right when they differ. `create` cannot be narrowed by name; the rest
      // is. No `escalate` or `bind`: both Roles grant only reads this role grants dev-api cluster-wide (ConfigMaps get,
      // list and watch, Secrets get), so the apiserver lets it make and bind them. With `escalate` on those names it
      // could write anything into a Role called `person-reader` in any namespace, and grant it.
      { apiGroups: ['rbac.authorization.k8s.io'], resources: ['roles'], verbs: ['create'] },
      {
        apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['person-reader', 'workspace-token-reader'], resources: ['rolebindings', 'roles'], verbs: ['get', 'update']
      },
      // Multi-user P3.8 (dev-api/person-pod.mjs): a person's pod's Role `agent` in their `dev-u-<id>`, and `dev-agent-exec`
      // in each of their workspace namespaces, read and put right when they differ, not only made once. By name; their
      // bindings are `rolebindings` above. Both grant only what this role and `edit` hold, so no `escalate`.
      {
        apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['agent', 'dev-agent-exec'], resources: ['roles'], verbs: ['get', 'update']
      },
      // Multi-user P1.8's grants migration and Phase 5 `workbench-user` ClusterRoleBindings (P5.1, P5.4).
      // `bind` is scoped by resourceNames to `workbench-user` alone so dev-api can grant Workbench access
      // without being able to bind any other ClusterRole (such as cluster-admin).
      {
        apiGroups: ['rbac.authorization.k8s.io'], resources: ['clusterrolebindings'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']
      },
      {
        apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['workbench-user'], resources: ['clusterroles'], verbs: ['bind']
      },
      {
        apiGroups: ['rbac.authorization.k8s.io'], resources: ['clusterroles'], verbs: ['get', 'list']
      },
      // Live Hooks Phase 5 (T-2): dev-api renders user tool namespaces, Deployments, and Services impersonating the caller.
      { apiGroups: [''], resources: ['groups', 'users'], verbs: ['impersonate'] },
      // Multi-user Phase 5 (P5.1): read S28/S29 ValidatingAdmissionPolicies and their bindings for status checks.
      {
        apiGroups: ['admissionregistration.k8s.io'], resources: ['validatingadmissionpolicies', 'validatingadmissionpolicybindings'], verbs: ['get', 'list']
      },
      // The Fleet layer under a workspace. The teardown reconciler reads Bundles to tell a live
      // workspace from a torn-down one, and deletes a BundleDeployment orphaned by a UI delete -
      // the one that otherwise keeps reinstalling a workspace so it can never be deleted. And it
      // writes them: since step 11 this API renders every Installation that does not provision a
      // cluster, when it is made and whenever its App or its spec changes, so a review an automation
      // starts with nobody's dashboard open is rendered, and no tab renders it a second time.
      {
        // `delete` for the same teardown: a deleted Installation's Bundles go first.
        apiGroups: ['fleet.cattle.io'], resources: ['bundles'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']
      },
      {
        apiGroups: ['fleet.cattle.io'], resources: ['bundledeployments'], verbs: ['get', 'list', 'delete']
      },
      // Which Fleet workspace a cluster is in, since step 11: dev-api renders the shares and previews
      // that target a downstream cluster, whose Bundles go in that cluster's workspace, not fleet-local.
      {
        apiGroups: ['fleet.cattle.io'], resources: ['clusters'], verbs: ['get', 'list']
      },
    ],
  });

  await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRoleBinding',
    metadata:   { name: API_NAME },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: API_NAME },
    subjects:   [{ kind: 'ServiceAccount', name: API_NAME, namespace }],
  });

  // It binds `edit` into each workspace it makes, and Kubernetes refuses to grant rights the
  // granter does not hold. So it holds them, which is the price of making a workspace whose
  // conversations can manage their own namespace.
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, `${ API_NAME }-edit`, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRoleBinding',
    metadata:   { name: `${ API_NAME }-edit` },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'edit' },
    subjects:   [{ kind: 'ServiceAccount', name: API_NAME, namespace }],
  });

  const usersOnPod = nodeUsersOnPod();

  await ensure('apps.deployments', namespace, API_NAME, {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   { namespace, name: API_NAME, labels },
    spec:       {
      replicas: 1,
      /*
       * Said rather than inherited. The default is 25% of one replica, which rounds to
       * maxUnavailable 0 and maxSurge 1 - the right answer, reached by arithmetic that is not
       * obvious and would change if this ever ran more than one. A release rolls this
       * Deployment (`rollWorkspaceApi`), and the whole point of rolling it is that the new pod
       * is Ready before the old one goes.
       */
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
      selector: { matchLabels: labels },
      template: {
        metadata: { labels, annotations: sourceAnnotations(base, namespace, API_NAME) },
        spec:     {
          serviceAccountName: API_NAME,
          containers:         [{
            name:    'api',
            image:   'node:24',
            command: ['node', '/seed/server.mjs'],
            ports:   [{ name: 'http', containerPort: API_PORT }],
            env:     [
              { name: 'PORT', value: String(API_PORT) },
              // The apiserver's own CA, so node verifies it rather than being told not to.
              { name: 'NODE_EXTRA_CA_CERTS', value: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt' },
              // The shared browser, which is the only thing here holding a github.com session:
              // it is what puts a comment's screenshots and recordings on user-attachments.
              { name: 'GITHUB_BROWSER_CDP', value: GITHUB_BROWSER_CDP },
              // The aggregator's group-version, whose discovery says whether its APIService is Available: spelled
              // once, in ui-aggregator-api/names.mjs, and handed to dev-api rather than written into it.
              { name: 'DEV_UI_AGG_GROUP_VERSION', value: UI_AGG_GROUP_VERSION },
            ],
            volumeMounts: [
              { name: 'seed', mountPath: '/seed', readOnly: true },
              // The Studio's agent pod keeps its workspace on this hostPath. Mounted here, read
              // only, so the evidence a review agent attaches to a comment - a recording, a
              // screenshot under /workspace/artifacts - can be served to the review panel.
              { name: 'agent-workspace', mountPath: AGENT_WORKSPACE_MOUNT, readOnly: true },
              /*
               * Writable, and that is a deliberate change rather than an oversight.
               *
               * It was read-only while this service only ever looked at a workspace's artifacts.
               * It now holds the review state too - the comments an agent has written and not yet
               * posted - which used to be a ConfigMap nobody could see and is now a file in the
               * artifact store, staged into the workspace (see reviewPaths in server.mjs).
               *
               * The alternative was to write through an exec into the workspace's own pod, and it
               * does not work for the case that matters: 54 of the 60 pull requests with review
               * state on this node have no workspace at all, so there is no pod to exec into and
               * the write has nowhere to go. This service is the only writer of that data either
               * way.
               */
              { name: 'workspaces', mountPath: WORKSPACES_MOUNT },
              // Each person's home (multi-user phase 2), which dev-api makes and keeps their data in. Writable, for that.
              usersOnPod.mount,
            ],
            readinessProbe: { httpGet: { path: '/', port: API_PORT }, periodSeconds: 10 },
          }],
          volumes: [
            { name: 'seed', configMap: { name: API_NAME } },
            { name: 'agent-workspace', hostPath: { path: NODE_AGENT, type: 'DirectoryOrCreate' } },
            { name: 'workspaces', hostPath: { path: WORKSPACES_HOST_PATH, type: 'DirectoryOrCreate' } },
            usersOnPod.volume,
          ],
        },
      },
    },
  });

  // `ensure` above is create-only, so a Deployment that already exists keeps the spec it was
  // created with - for ever. This brings back the mounts that have to be right, on this cluster's
  // dev-api: `base`, not BASE, for the reason at the top of this function.
  await reconcileApiMounts(namespace, base);
  await dropSecretOwnerEnv(namespace, base);

  await ensure('services', namespace, API_NAME, {
    apiVersion: 'v1',
    kind:       'Service',
    metadata:   { namespace, name: API_NAME, labels },
    spec:       { selector: labels, ports: [{ name: 'http', port: API_PORT, targetPort: 'http' }] },
  });

  // Step C1: the aggregated API, a process of its own beside dev-api. Only on `local`, which is where
  // the page's calls go. Last, because it does not depend on dev-api and its install may wait seconds
  // for its pod, which dev-api's update should not.
  if (!cluster || cluster === DEFAULT_CLUSTER) {
    await ensureUiAggregatorApi().catch(() => undefined);
  }
}

/**
 * Create one of ui-aggregator-api's objects, or bring the fields this release owns up to date in it,
 * unless a later release stamped it.
 *
 * `ensure` is create-only and `ensureRules` rewrites a role whatever wrote it, so a tab left open
 * across a release would put an older role back on every load. These objects carry the version label
 * the source ConfigMaps carry, and the same rule: a later release's object is left alone. What is
 * compared is the projection in UI_AGG_OWNED, so a field the apiserver defaulted or dev-api owns (the
 * APIService's caBundle) never reads as a change. `restamp` writes the label even when nothing else
 * differs: the APIService's label is the cheap read that says the whole install is this release's.
 */
async function ensureVersioned(type: string, namespace: string | null, name: string, body: Json, owned: 'rules' | 'service' | 'apiService' | 'roleTemplate' | 'admissionPolicy' | 'admissionBinding', base: string, restamp = false, rawApiPath?: string): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  // The release pin (release-pin.mjs): one naming another release leaves the object as it is, a missing one too.
  if (await installPinned(`${ type }/${ name }`)) {
    return;
  }

  const collection = rawApiPath ? `${ base }/${ rawApiPath }` : `${ base }/v1/${ type }`;
  const path = namespace && !rawApiPath ? `${ collection }/${ namespace }/${ name }` : `${ collection }/${ name }`;
  const stampedLabels = (labels?: Json) => ({ ...(labels || {}), [VERSION_LABEL]: OUR_VERSION });
  let live: Json | null = null;

  try {
    live = await devFetch(path);
  } catch (e: any) {
    // Only a 404 means there is nothing there; anything else is doubt, and doubt writes nothing.
    if (e?.status !== 404) {
      noteInstall(`${ type }/${ name }`, String(e?.message || e).slice(0, 200));

      return;
    }
  }

  try {
    if (!live) {
      await devFetch(collection, { method: 'POST', body: JSON.stringify({ ...body, metadata: { ...body.metadata, labels: stampedLabels(body.metadata?.labels) } }) });
    } else {
      const stamped = String(live.metadata?.labels?.[VERSION_LABEL] || '');
      const same = JSON.stringify(UI_AGG_OWNED[owned](live)) === JSON.stringify(UI_AGG_OWNED[owned](body));

      // A later release's object is left alone, unless the pin names this release (Phase 5c): then it is put back.
      const putBack = !!stamped && laterThan(stamped, OUR_VERSION) && pinnedHere();

      if (!putBack && ((stamped && laterThan(stamped, OUR_VERSION)) || (same && (!restamp || stamped === OUR_VERSION)))) {
        noteInstall(`${ type }/${ name }`, null);

        return;
      }
      const merged = uiAggMerge(owned, live, body);
      // The live labels, but for the ones that aggregate a role into the stock roles (P1.5: the body carries none, and
      // a PUT that kept the live ones would never take them off), then the body's own, then the stamp.
      const kept = Object.fromEntries(Object.entries(live.metadata?.labels || {}).filter(([key]) => !UI_AGG_AGGREGATE_LABEL.test(key)));

      await devFetch(path, { method: 'PUT', body: JSON.stringify({ ...merged, metadata: { ...live.metadata, labels: stampedLabels({ ...kept, ...(body.metadata?.labels || {}) }) } }) });
    }
    noteInstall(`${ type }/${ name }`, null);
  } catch (e: any) {
    const why = String(e?.message || e);

    noteInstall(`${ type }/${ name }`, /409|already exists/i.test(why) ? null : why.slice(0, 200));
  }
}

/**
 * How long after a page load the APIService is tried again while no Ready pod of this release serves it, in seconds.
 * Every 5 s for the first half minute, which is when a new installation's pod becomes Ready (its image downloaded in
 * about 20 s on a fresh node): a first retry at 20 s that just missed it left setup waiting 40 s more (P2).
 */
const UI_AGG_RETRY_S = [5, 5, 5, 5, 5, 5, 10, 20, 40, 80, 160];
let uiAggRetries = 0;
/**
 * The APIService this page is still waiting to make, and its one retry. Over a slow link the pod is Ready long after
 * the retries above end (lap 3b's P1: 11 minutes, with node:24 downloading), so the readiness reads also ask as soon as
 * they see the pod Ready (askUiAggregatorApiService), and setup finishes with nobody pressing Retry.
 */
let uiAggPending: { objects: Json; base: string } | null = null;
let uiAggTimer: ReturnType<typeof setTimeout> | null = null;
let uiAggAsking = false;

/**
 * ui-aggregator-api, step C1: the Kubernetes aggregated API the extension will talk to for everything
 * extension-specific, as its own process (ui-aggregator-api/server.mjs). The bodies and why each
 * exists are ui-aggregator-install.mjs's; this is the order:
 *
 *   1. its source, with ensureSourceConfigMap's rules (the version label, a later release left alone,
 *      key by key), and the roll only when this tab's write landed. A cheap read when it is current;
 *   2. the cheap read: an APIService this release or a later one stamped means the rest was written
 *      by it too, so a page load costs two small GETs in the steady state;
 *   3. its account and rights, before its pod: the first thing the process does is read the front
 *      proxy's CA and its own Secret with them;
 *   4. the Deployment and the Service;
 *   5. the APIService, last, and only once the Service reaches a Ready pod of this release (or a later
 *      one) that names its caBundle. An APIService that exists before anything serves it is a group
 *      whose discovery fails, and while any group's discovery fails the namespace controller finishes
 *      no namespace deletion on the cluster. A pod still rolling out, or one whose release is older
 *      (its source write failed, say), is asked again a few times over the next five minutes, as soon
 *      as the readiness reads see its pod Ready (askUiAggregatorApiService), and on the next page load.
 *
 * Installation stays in the page, as the owner decided; quiet and recorded like the rest (noteInstall).
 */
export async function ensureUiAggregatorApi(): Promise<void> {
  /*
   * The release pin (release-pin.mjs), before anything: under a pin naming another release the APIService's stamp is
   * not this tab's to judge, and the gate below would only wait on a pod of the pinned release and ask again for minutes.
   */
  if (await installPinned(UI_AGG_NAME)) {
    return;
  }
  uiAggRetries = 0;
  const base = clusterBase(DEFAULT_CLUSTER);
  const namespace = DEV_SYSTEM_NAMESPACE;
  const objects = uiAggregatorObjects({ namespace });

  await ensureDevNamespace(base);
  if (await ensureSourceConfigMap(base, namespace, UI_AGG_NAME, objects.labels, { 'server.mjs': UI_AGG_SERVER, version: OUR_VERSION })) {
    await rollDeployment(namespace, UI_AGG_NAME, base);
  } else {
    await rollOntoSource(namespace, UI_AGG_NAME, base);
  }
  const live = await devFetch(`${ base }/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`).catch(() => null);
  const stamped = String(live?.metadata?.labels?.[VERSION_LABEL] || '');

  // A later release's stamp ends it too, unless the pin names this release (Phase 5c): then the rest is put back.
  if (live && stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere()) {
    return;
  }
  if (live && stamped === OUR_VERSION) {
    // Re-check admission policies even on same-version loads so CEL updates land on existing clusters.
    for (const policy of objects.installAccess().admissionPolicies) {
      await ensureVersioned(policy.type, null, policy.body.metadata.name, policy.body, policy.owned, base);
    }

    return;
  }
  await ensure('serviceaccounts', namespace, UI_AGG_NAME, objects.serviceAccount, base);
  await ensureVersioned('rbac.authorization.k8s.io.roles', namespace, UI_AGG_NAME, objects.role, 'rules', base);
  await ensure('rbac.authorization.k8s.io.rolebindings', namespace, UI_AGG_NAME, objects.roleBinding, base);
  await ensure('rbac.authorization.k8s.io.rolebindings', 'kube-system', UI_AGG_AUTH_READER, objects.authReaderBinding, base);
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_NAME, objects.clusterRole, 'rules', base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, UI_AGG_NAME, objects.clusterRoleBinding, base);
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_CALLERS, objects.callersRole, 'rules', base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, UI_AGG_CALLERS, objects.callersBinding, base);
  // C2: who may ask for a workspace's scale, aggregated into admin and edit; bound to no one itself.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_SCALERS, objects.scalersRole, 'rules', base);
  // C3: who may read the workspaces and their statuses, aggregated into view, edit and admin.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_READERS, objects.readersRole, 'rules', base);
  // C4a: who may write to dev-api through it, aggregated into edit and admin, as services/proxy is.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_WRITERS, objects.writersRole, 'rules', base);
  // C4b: who may make the page's Kubernetes writes through it, aggregated into edit and admin.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_KUBE_WRITERS, objects.kubeWritersRole, 'rules', base);
  // C5: who may open the page's streams through it, aggregated into edit and admin, as services/proxy is.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, UI_AGG_STREAMERS, objects.streamsRole, 'rules', base);
  // P4.6: who may edit cluster defaults without full admin rights (F40.4-F40.5); bound to no one by default.
  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, objects.defaultsEditorRole.metadata.name, objects.defaultsEditorRole, 'rules', base);
  // P5.1: workbench-user ClusterRole, dev-system/workbench-admission ConfigMap, three Rancher project RoleTemplates,
  // and S28/S29 ValidatingAdmissionPolicies + Bindings. Each ensureVersioned/ensure call logs its own failure via
  // noteInstall without aborting the rest of ensureUiAggregatorApi.
  const access = objects.installAccess();

  await ensureVersioned('rbac.authorization.k8s.io.clusterroles', null, access.workbenchUserRole.metadata.name, access.workbenchUserRole, 'rules', base);
  await ensure('configmaps', namespace, access.admissionConfigMap.metadata.name, access.admissionConfigMap, base);
  for (const tpl of access.roleTemplates) {
    // Rancher Steve rejects POST on /v1/management.cattle.io.roletemplates with 403; use the raw k8s API instead.
    await ensureVersioned(tpl.type, null, tpl.body.metadata.name, tpl.body, tpl.owned, base, false, 'apis/management.cattle.io/v3/roletemplates');
  }
  for (const policy of access.admissionPolicies) {
    await ensureVersioned(policy.type, null, policy.body.metadata.name, policy.body, policy.owned, base);
  }
  // Made marked as rolled onto the source this load holds (rollOntoSource): `ensure` only creates.
  Object.assign(objects.deployment.spec.template.metadata, { annotations: sourceAnnotations(base, namespace, UI_AGG_NAME) });
  await ensure('apps.deployments', namespace, UI_AGG_NAME, objects.deployment, base);
  await ensureVersioned('services', namespace, UI_AGG_NAME, objects.service, 'service', base);
  await ensureUiAggregatorApiService(objects, base);
}

/**
 * Step 5 above, on its own so the retries repeat only it.
 *
 * The gate needs no front proxy: the process's `/status` is read through the apiserver's service
 * proxy, which reaches only a Ready endpoint ("no endpoints available" otherwise), and the pod is Ready
 * only while it serves TLS with a certificate the APIService would trust. The answer names the release
 * the pod runs and the caBundle to create the APIService with.
 */
async function ensureUiAggregatorApiService(objects: Json, base: string): Promise<void> {
  // The release pin (release-pin.mjs): the retries below come back here, so it is asked here and not only above.
  if (await installPinned(`apiservices/${ UI_AGG_APISERVICE }`)) {
    return;
  }
  // One ask at a time, checked after the await above: a retry and the readiness reads' ask would both write it.
  if (uiAggAsking) {
    return;
  }
  uiAggAsking = true;
  if (uiAggTimer) {
    clearTimeout(uiAggTimer);
    uiAggTimer = null;
  }
  try {
    const served =await devFetch(`${ base }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/services/https:${ UI_AGG_NAME }:${ UI_AGG_SERVICE_PORT }/proxy${ UI_AGG_STATE_PATH }`, { timeoutMs: 10_000 }).catch((e: Error) => ({ unreachable: e?.message || String(e) }));
    const release = String(served?.release || '');
    // Under a pin naming this release (Phase 5c), only a pod of this release will do: a later one's is being replaced.
    const current = !!release && (release === OUR_VERSION || (laterThan(release, OUR_VERSION) && !pinnedHere()));

    if (!served?.ready || !served.caBundle || !current) {
      const why = served?.unreachable ? `its Service reaches no Ready pod yet (${ served.unreachable })` : !current ? `the Ready pod runs ${ release || 'an unknown release' }, not ${ OUR_VERSION }` : served.why || 'it is not serving yet';

      noteInstall(`apiservices/${ UI_AGG_APISERVICE }`, `waiting for ${ UI_AGG_NAME } to serve ${ UI_AGG_GROUP }: ${ why }`);
      uiAggPending = { objects, base };
      if (uiAggRetries < UI_AGG_RETRY_S.length) {
        uiAggTimer = setTimeout(() => ensureUiAggregatorApiService(objects, base).catch(() => undefined), UI_AGG_RETRY_S[uiAggRetries++] * 1000);
      }

      return;
    }
    uiAggPending = null;
    noteInstall(`apiservices/${ UI_AGG_APISERVICE }`, null);
    await ensureVersioned('apiregistration.k8s.io.apiservices', null, UI_AGG_APISERVICE, objects.apiService(served.caBundle), 'apiService', base, true);
  } finally {
    uiAggAsking = false;
  }
}

/**
 * The readiness reads saw the aggregator's pod Ready with no APIService: ask now, rather than at the next retry or none
 * (lap 3b's P1). Nothing unless this page's install is still waiting to make it, so it writes nothing new: it is
 * ensureUiAggregatorApiService's own retry, brought forward.
 */
export function askUiAggregatorApiService(): void {
  if (CHANNEL === 'live' || !uiAggPending) {
    return;
  }
  const { objects, base } = uiAggPending;

  ensureUiAggregatorApiService(objects, base).catch(() => undefined);
}

/**
 * Proof modes an administrator may set by hand on a Deployment this page keeps, weakest first (ext-api-install.mjs:
 * `DEV_CRED_GITHUB_PROOF`, enforce by `kubectl set env`). A page load never puts one back to a weaker mode than the
 * live Deployment runs; a release that makes a stronger one its default still reaches every install.
 */
const TEMPLATE_PROOF_MODES: Record<string, string[]> = { DEV_CRED_GITHUB_PROOF: ['report', 'enforce'] };

/**
 * Whether `live` holds everything `want` says: each key `want` sets at the same value, and a list the same length.
 * A key only `live` has is the apiserver's default (a port's protocol, a probe's timeout) and is no difference.
 */
export function templateHolds(live: any, want: any): boolean {
  if (Array.isArray(want)) {
    return Array.isArray(live) && live.length === want.length && want.every((item, i) => templateHolds(live[i], item));
  }
  if (want && typeof want === 'object') {
    return !!live && typeof live === 'object' && Object.keys(want).every((key) => templateHolds(live[key], want[key]));
  }

  return live === want;
}

/**
 * Keep a Deployment's pod template this release's, and say whether it was rewritten (which rolls it).
 *
 * `ensure` creates and never rewrites, so an install made before a release that changed a template keeps the old
 * one for ever: external-services-api made before multi-user P1.6a had no `proof-key` volume, refused every proof
 * with a 503, and every dev-shell command ran without one (handoffs/p1-verify-d.md). So the template is compared
 * and written when it differs, as ensureRules does for roles, and nothing else of the Deployment is touched. What
 * is compared is what the release says, not what the apiserver added to it; a later release's stamp is left alone,
 * as the source's is, so a tab left open across a release does not put an older template back.
 */
async function ensureTemplate(namespace: string, name: string, body: Json, base = BASE): Promise<boolean> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return false;
  }
  if (await installPinned(`apps.deployments/${ name }`)) {
    return false;
  }
  const url = `${ base }/v1/apps.deployments/${ namespace }/${ name }`;
  const live = await devFetch(url).catch(() => null);
  const stamped = String(live?.metadata?.labels?.[VERSION_LABEL] || '');

  // None yet: `ensure` makes it, whole, further on.
  if (!live || (stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere())) {
    return false;
  }
  const template = JSON.parse(JSON.stringify(body.spec.template));
  const running = live.spec?.template?.spec?.containers || [];

  for (const [i, container] of (template.spec.containers || []).entries()) {
    container.env = (container.env || []).map((e: Json) => {
      const modes = TEMPLATE_PROOF_MODES[e.name];
      const was = (running[i]?.env || []).find((r: Json) => r?.name === e.name)?.value;

      return modes && modes.indexOf(was) > modes.indexOf(e.value) ? { ...e, value: was } : e;
    });
  }
  if (templateHolds(live.spec?.template, template)) {
    return false;
  }
  // The live template's annotations (the last roll's stamp) stay: what changes is what the release says. A rewrite rolls
  // the pods onto the source this release holds, so it is marked as one (SOURCE_ANNOTATION).
  const annotations = { ...(live.spec.template.metadata?.annotations || {}), ...sourceAnnotations(base, namespace, name) };

  template.metadata = { ...template.metadata, ...(Object.keys(annotations).length ? { annotations } : {}) };
  try {
    await devFetch(url, {
      method: 'PUT',
      body:   JSON.stringify({
        ...live, metadata: { ...live.metadata, labels: { ...(live.metadata?.labels || {}), [VERSION_LABEL]: OUR_VERSION } }, spec: { ...live.spec, template },
      }),
    });
    noteInstall(`apps.deployments/${ name }`, null);

    return true;
  } catch (e: any) {
    const why = String(e?.message || e);

    // Another tab's write in between (409) is this one's done.
    noteInstall(`apps.deployments/${ name }`, /409/.test(why) ? null : why.slice(0, 200));

    return false;
  }
}

/**
 * external-services-api: every outside service, and the tokens it uses them with. Since step B1 it
 * is GitHub's - the token, the client, the GitHub store - and since B2 Jira's and Confluence's, and
 * dev-api reaches all three only through it (ext-api/server.mjs); since B3 it also answers a
 * workspace's git and gh with their GitHub credentials. Installed here, beside dev-api and by the
 * same page load, as dev-api is: a ConfigMap holding its bundled source with the version label, a
 * ServiceAccount, the RBAC it needs (a Role to LIST the secret stores, a ClusterRole to review a
 * caller's token, and one to read a workspace's Installation), a Deployment, and a ClusterIP
 * Service. The bodies are ext-api-install.mjs's. Its Deployment's pod template is kept this release's since
 * multi-user P1's verification (ensureTemplate); everything else is made once.
 *
 * Quiet, like everything else this extension installs, and recorded the same way (`ensure`).
 */
export async function ensureExternalServicesApi(cluster = ''): Promise<void> {
  const namespace = DEV_SYSTEM_NAMESPACE;
  // Named, not taken from BASE: see ensureWorkspaceApi.
  const base = cluster ? clusterBase(cluster) : BASE;
  const objects = extApiObjects({ namespace, workspacesHostPath: WORKSPACES_HOST_PATH });

  await ensureDevNamespace(base);

  // The source first, since a Deployment naming an absent ConfigMap never starts; rolled only when
  // this tab wrote it (ensureSourceConfigMap). An upgraded install's Deployment then gets this release's
  // template (ensureTemplate), which rolls it onto the new source as well, so it is not rolled twice.
  await noteStampedOnly(base, namespace, EXT_API_NAME, { 'server.mjs': EXT_API_SERVER }).catch(() => undefined);
  const sourced = await ensureSourceConfigMap(base, namespace, EXT_API_NAME, objects.labels, { 'server.mjs': EXT_API_SERVER, version: OUR_VERSION });

  if (!await ensureTemplate(namespace, EXT_API_NAME, objects.deployment, base) && sourced) {
    await rollDeployment(namespace, EXT_API_NAME, base);
  } else if (!sourced) {
    await rollOntoSource(namespace, EXT_API_NAME, base);
  }

  // Its identity and its rights before its pod: the first thing it does is LIST the secret stores
  // and review dev-api's token. The rules are kept current (ensureRules); the bindings are made once.
  await ensure('serviceaccounts', namespace, EXT_API_NAME, objects.serviceAccount, base);
  await ensureRules('rbac.authorization.k8s.io.clusterroles', EXT_API_NAME, objects.clusterRole, base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, EXT_API_NAME, objects.clusterRoleBinding, base);
  await ensureRules('rbac.authorization.k8s.io.roles', `${ namespace }/${ EXT_API_NAME }`, objects.role, base);
  await ensure('rbac.authorization.k8s.io.rolebindings', namespace, EXT_API_NAME, objects.roleBinding, base);
  // Step B3: reading a workspace's Installation, to answer its credential helper as its owner. Its
  // own ClusterRole, which an older tab does not know and so never rewrites (ext-api-install.mjs).
  // Written in the same pass as the roll above and before the new pod can be Ready; a workspace
  // that asks in between is told to ask again (a 503), which its helper does.
  await ensureRules('rbac.authorization.k8s.io.clusterroles', EXT_API_INSTALLATIONS, objects.installationsRole, base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, EXT_API_INSTALLATIONS, objects.installationsBinding, base);
  // Made marked as rolled onto the source this load holds (rollOntoSource): `ensure` only creates.
  Object.assign(objects.deployment.spec.template.metadata, { annotations: sourceAnnotations(base, namespace, EXT_API_NAME) });
  await ensure('apps.deployments', namespace, EXT_API_NAME, objects.deployment, base);
  await ensure('services', namespace, EXT_API_NAME, objects.service, base);
}

// s6 service: headful Chromium binds CDP only on 127.0.0.1:9222, so forward the pod IP's 9222 to it.
// Connect by IP, not the service name - Chrome rejects a Host header that is not localhost or an IP.
const GITHUB_BROWSER_CDP_PROXY = `#!/usr/bin/with-contenv bash
# s6 service (mounted into /custom-services.d/): exposes Chromium's CDP to the
# compose network. Headful Chromium only binds 127.0.0.1:9222, so we forward
# <container-ip>:9222 -> 127.0.0.1:9222. Connect using the IP, not the
# service name - Chrome rejects non-localhost/non-IP Host headers.
exec python3 - <<'PYEOF'
import asyncio, socket

def container_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(('10.255.255.255', 1))  # no traffic sent; selects default-route iface
    ip = s.getsockname()[0]
    s.close()
    return ip

async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass

async def handle(client_r, client_w):
    try:
        upstream_r, upstream_w = await asyncio.open_connection('127.0.0.1', 9222)
    except Exception:
        client_w.close()
        return
    await asyncio.gather(pipe(client_r, upstream_w), pipe(upstream_r, client_w))

async def main():
    ip = container_ip()
    server = await asyncio.start_server(handle, ip, 9222)
    print(f'cdp-proxy: {ip}:9222 -> 127.0.0.1:9222', flush=True)
    async with server:
        await server.serve_forever()

asyncio.run(main())
PYEOF
`;

// s6 service: deliberately inert. The real keepalive held a Selkies primary client so the display
// never tore to 1x1, but that fought a human trying to sign in ("a new primary client connected").
// This browser is CDP-only for uploads (which set their own viewport), so nothing needs it.
const GITHUB_BROWSER_KEEPALIVE = `#!/usr/bin/with-contenv bash
# Inert: see api.ts. Do not restore the real keepalive without making it yield to a human viewer.
exec sleep infinity
`;

/**
 * Create the shared GitHub browser this extension owns: one Chromium in dev-system that carries the
 * github.com login and is the only thing here that can upload to user-attachments. Moved here from a
 * hand-applied `browser` in extension-studio so a version of this extension brings it, heals it, and
 * names it for what it is. Same shape as ensureWorkspaceApi: a ConfigMap of s6 services, a Deployment,
 * a Service. The login lives on a node hostPath, so it survives the pod and carried over the move.
 */
export async function ensureGithubBrowser(): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  // Before anything is written into it; see ensureDevNamespace.
  await ensureDevNamespace();

  const name = GITHUB_BROWSER_NAME;
  const namespace = DEV_SYSTEM_NAMESPACE;
  const labels = { app: name };
  const cmName = `${ name }-services`;
  const data = { 'cdp-proxy': GITHUB_BROWSER_CDP_PROXY, 'stream-keepalive': GITHUB_BROWSER_KEEPALIVE };
  const cmUrl = `${ BASE }/v1/configmaps/${ namespace }/${ cmName }`;
  const existing = await devFetch(cmUrl).catch(() => null);

  if (!existing) {
    await devFetch(`${ BASE }/v1/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name: cmName, labels }, data,
      }),
    }).catch(() => null);
  } else if (existing.data?.['cdp-proxy'] !== GITHUB_BROWSER_CDP_PROXY || existing.data?.['stream-keepalive'] !== GITHUB_BROWSER_KEEPALIVE) {
    await devFetch(cmUrl, { method: 'PUT', body: JSON.stringify({ ...existing, data }) }).catch(() => null);
  }

  await ensure('apps.deployments', namespace, name, {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   { namespace, name, labels },
    spec:       {
      replicas: 1,
      selector: { matchLabels: labels },
      // Recreate: the login is one Chromium profile on a hostPath, and two Chromiums on one profile
      // corrupt it, which is why nothing here rolls a second pod alongside the first.
      strategy: { type: 'Recreate' },
      template: {
        metadata: { labels },
        spec:     {
          containers: [{
            name:  name,
            image: GITHUB_BROWSER_IMAGE,
            // Not left to Kubernetes to decide. The default for a `:latest` tag is `Always`, so
            // every recreation of this pod re-pulled - and linuxserver rebuild that image often
            // enough that a pull lands a new digest, which leaves the previous one untagged in
            // containerd with nothing to remove it. Six of them had collected at 1.18GB each,
            // plus their extracted snapshots, because this pod was being recreated every minute
            // or so. The image is wanted when it is genuinely absent, not on every restart.
            imagePullPolicy: 'IfNotPresent',
            ports: [
              { name: 'http', containerPort: 3000 },
              { name: 'cdp', containerPort: 9222 },
            ],
            env: [
              { name: 'PUID', value: '1000' },
              { name: 'PGID', value: '1000' },
              { name: 'CUSTOM_PORT', value: '3000' },
              { name: 'TITLE', value: 'GitHub' },
              { name: 'NODE_IP', valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: 'status.hostIP' } } },
              { name: 'CHROME_CLI', value: GITHUB_BROWSER_CHROME_CLI },
            ],
            volumeMounts: [
              { name: 'config', mountPath: '/config' },
              { name: 'dshm', mountPath: '/dev/shm' },
              { name: 'services', mountPath: '/custom-services.d/cdp-proxy', subPath: 'cdp-proxy' },
              { name: 'services', mountPath: '/custom-services.d/stream-keepalive', subPath: 'stream-keepalive' },
            ],
          }],
          volumes: [
            // The login, on the node so it survives the pod - the same path the old browser used.
            { name: 'config', hostPath: { path: NODE_BROWSER, type: 'DirectoryOrCreate' } },
            { name: 'dshm', emptyDir: { medium: 'Memory' } },
            { name: 'services', configMap: { name: cmName, defaultMode: 0o755 } },
          ],
        },
      },
    },
  });

  await ensure('services', namespace, name, {
    apiVersion: 'v1',
    kind:       'Service',
    metadata:   { namespace, name, labels },
    spec:       {
      selector: labels,
      ports:    [
        { name: 'http', port: 3000, targetPort: 'http' },
        { name: 'cdp', port: 9222, targetPort: 'cdp' },
      ],
    },
  });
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

// ── Multi-user Phase 5: Access gate, People & All-workspaces scope ───────────────────────────────────

export interface AccessCheckResult {
  allowed: boolean;
  removed?: boolean;
  groupName?: string;
}

/** Check whether the signed-in Rancher user has Workbench access (GET /access/check). */
export async function checkAccess(): Promise<AccessCheckResult> {
  try {
    const res = await devFetch(`${ DEV_API }/access/check`, { timeoutMs: 8_000 });

    if (res && typeof res === 'object' && typeof res.allowed === 'boolean') {
      return {
        allowed:   res.allowed,
        removed:   Boolean(res.removed),
        groupName: String(res.groupName || ''),
      };
    }
  } catch (e: Json) {
    if (Number(e?.status) === 403) {
      return { allowed: false, removed: Boolean(e?.removed), groupName: String(e?.groupName || '') };
    }
  }

  return { allowed: false };
}

/** List every workspace across all people (administrators only, GET /workspaces?scope=all). */
export async function listWorkspacesAll(): Promise<DevWorkspace[]> {
  const res = await devFetch(`${ DEV_API }/workspaces?scope=all`, { timeoutMs: 10_000 });

  return Array.isArray(res?.workspaces) ? res.workspaces : (Array.isArray(res) ? res : []);
}

/** List people and groups with Workbench access (administrators only, GET /people). */
export async function listPeople(): Promise<Json> {
  return devFetch(`${ DEV_API }/people`, { timeoutMs: 10_000 });
}

/** Search Rancher users for Give access combobox (GET /people/search?q=). */
export async function searchRancherUsers(query: string): Promise<Json[]> {
  const res = await devFetch(`${ DEV_API }/people/search?q=${ encodeURIComponent(query) }`, { timeoutMs: 8_000 });

  return Array.isArray(res?.users) ? res.users : (Array.isArray(res) ? res : []);
}

/** Search Rancher groups for Group access combobox (GET /people/groups?q=). */
export async function searchRancherGroups(query: string): Promise<Json[]> {
  const res = await devFetch(`${ DEV_API }/people/groups?q=${ encodeURIComponent(query) }`, { timeoutMs: 8_000 });

  return Array.isArray(res?.groups) ? res.groups : (Array.isArray(res) ? res : []);
}

/** Give one Rancher user access to Workbench (POST /people). */
export async function givePersonAccess(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people`, { method: 'POST', body: JSON.stringify({ userId }) });
}

/** Remove one person's Workbench access with a required reason (DELETE /people/:id). */
export async function removePersonAccess(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }`, {
    method:  'DELETE',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Restore a removed person's Workbench access (POST /people/:id/restore). */
export async function restorePersonAccess(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/restore`, { method: 'POST', body: '{}' });
}

/** Stop a person's agent pod with a required reason (POST /people/:id/stop-agent). */
export async function stopPersonAgent(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/stop-agent`, {
    method:  'POST',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Remove a removed person's kept data with a required reason (DELETE /people/:id/data). */
export async function removePersonData(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/data`, {
    method:  'DELETE',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Remove one old copy from the adopted person's sheet (DELETE /people/:id/old-copies/:kind). */
export async function removeOldCopy(userId: string, kind: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/old-copies/${ encodeURIComponent(kind) }`, { method: 'DELETE' });
}

/** Set the Rancher group that has access to Workbench (PUT /people/group). */
export async function setAccessGroup(groupId: string, name?: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/group`, { method: 'PUT', body: JSON.stringify({ groupId, ...(name ? { name } : {}) }) });
}

/** Stop using the Rancher group for Workbench access (DELETE /people/group). */
export async function clearAccessGroup(): Promise<Json> {
  return devFetch(`${ DEV_API }/people/group`, { method: 'DELETE' });
}

export interface ProjectMemberStockRole {
  kind: 'stock-member' | 'stock-owner' | 'stock-readonly';
  roleTemplateName: string;
  bindingName: string;
}

export interface ProjectMemberEntry {
  userId: string;
  principalId?: string;
  owner?: string;
  displayName: string;
  login: string;
  role: 'collaborator' | 'viewer' | 'none';
  hasWorkbenchAccess?: boolean;
  activeConversations?: number;
  stockRoles?: ProjectMemberStockRole[];
  bindings?: { name: string; roleTemplateName: string; kind: string }[];
}

export interface MembersListResponse {
  projectId: string;
  backingNamespace: string;
  hasHooks?: boolean;
  members: ProjectMemberEntry[];
}

export interface MemberSearchCandidate {
  id: string;
  userId: string;
  principalId: string;
  displayName: string;
  login: string;
  hasAccess?: boolean;
}

/** List current project members and legacy stock-role bindings on the caller's project (GET /members). */
export async function listMembers(): Promise<MembersListResponse> {
  const res = await devFetch(`${ DEV_API }/members`, { timeoutMs: 10_000 });

  return {
    projectId:        String(res?.projectId || ''),
    backingNamespace: String(res?.backingNamespace || ''),
    hasHooks:         Boolean(res?.hasHooks),
    members:          Array.isArray(res?.members) ? res.members : [],
  };
}

/**
 * Search Rancher users for the Members combobox (Q2 (a)):
 * tries Rancher's `/v3/principals?action=search` first so Rancher's own access check runs,
 * and falls back to `GET /members/search?q=` on 403/401.
 */
export async function searchMembers(query: string): Promise<MemberSearchCandidate[]> {
  const q = String(query || '').trim();

  if (!q) {
    return [];
  }
  try {
    const res = await devFetch('/v3/principals?action=search', {
      method:    'POST',
      timeoutMs: 8_000,
      body:      JSON.stringify({ name: q, principalType: 'user' }),
    });
    const list = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);

    return list
      .filter((p: Json) => !p?.principalType || p.principalType === 'user')
      .map((p: Json) => {
        const principalId = String(p?.id || '');
        const login = String(p?.loginName || p?.login || principalId.split('://')[1] || '').trim();
        const displayName = String(p?.name || p?.displayName || login || principalId).trim();
        const userId = String(p?.userId || (principalId.startsWith('local://') ? principalId.slice('local://'.length) : '')).trim();

        return {
          id: principalId || userId || login,
          userId,
          principalId,
          displayName,
          login,
          hasAccess: p?.hasAccess,
        };
      });
  } catch (e: Json) {
    const status = Number(e?.status ?? e?.statusCode ?? 0);

    if (status !== 403 && status !== 401) {
      throw e;
    }
  }
  const fallback = await devFetch(`${ DEV_API }/members/search?q=${ encodeURIComponent(q) }`, { timeoutMs: 8_000 });
  const items = Array.isArray(fallback?.users) ? fallback.users : (Array.isArray(fallback) ? fallback : []);

  return items.map((u: Json) => ({
    id:          String(u?.id || u?.userId || u?.principalId || ''),
    userId:      String(u?.userId || u?.id || ''),
    principalId: String(u?.principalId || (u?.userId ? `local://${ u.userId }` : '')),
    displayName: String(u?.displayName || u?.name || u?.login || ''),
    login:       String(u?.login || u?.username || ''),
    hasAccess:   u?.hasAccess,
  }));
}

/** Notify dev-api immediately after an owner creates/updates/deletes a PRTB (POST /members/notify). */
export async function notifyMembers(payload: Record<string, unknown> = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/members/notify`, {
    method: 'POST',
    body:   JSON.stringify(payload),
  });
}

/** Mark a shared workspace as seen by the current person (POST /workspaces/:w/seen). */
export async function markWorkspaceSeen(name: string): Promise<Json> {
  return devFetch(`${ DEV_API }/workspaces/${ encodeURIComponent(name) }/seen`, {
    method: 'POST',
    body:   '{}',
  });
}

/** List workspaces shared with the current person (GET /workspaces?scope=shared). */
export async function listSharedWorkspaces(): Promise<DevWorkspace[]> {
  const res = await devFetch(`${ DEV_API }/workspaces?scope=shared`, { timeoutMs: 10_000 });

  return Array.isArray(res?.workspaces) ? res.workspaces : (Array.isArray(res) ? res : []);
}

/** Create a ProjectRoleTemplateBinding directly through Rancher as the project owner (N2.4). */
export async function createMemberBinding(opts: {
  projectId: string;
  userId?: string;
  principalId?: string;
  roleTemplateName: 'workbench-collaborator' | 'workbench-viewer';
}): Promise<Json> {
  const projectId = opts.projectId.includes(':') ? opts.projectId : `local:${ opts.projectId }`;
  const body: Record<string, string> = {
    type:           'projectRoleTemplateBinding',
    projectId,
    roleTemplateId: opts.roleTemplateName,
  };

  if (opts.principalId) {
    body.userPrincipalId = opts.principalId;
  } else if (opts.userId) {
    body.userId = opts.userId;
  }

  return devFetch('/v3/projectroletemplatebindings', {
    method: 'POST',
    body:   JSON.stringify(body),
  });
}

/** Delete a ProjectRoleTemplateBinding directly through Rancher as the project owner (N2.4). */
export async function deleteMemberBinding(opts: {
  backingNamespace: string;
  bindingName: string;
}): Promise<Json> {
  const id = `${ opts.backingNamespace }:${ opts.bindingName }`;

  try {
    return await devFetch(`/v3/projectroletemplatebindings/${ encodeURIComponent(id) }`, { method: 'DELETE' });
  } catch (e: Json) {
    if (Number(e?.status) === 404) {
      return {};
    }
    return devFetch(
      `/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(opts.backingNamespace) }/projectroletemplatebindings/${ encodeURIComponent(opts.bindingName) }`,
      { method: 'DELETE' },
    );
  }
}

/**
 * Change a member's PRTB role directly through Rancher as the project owner (N2.4).
 * Patches `roleTemplateName` if Rancher allows it; otherwise creates the replacement binding
 * and deletes the old one so the member never briefly loses access on a promotion.
 */
export async function patchMemberBinding(opts: {
  projectId: string;
  backingNamespace: string;
  bindingName: string;
  userId?: string;
  principalId?: string;
  roleTemplateName: 'workbench-collaborator' | 'workbench-viewer';
}): Promise<Json> {
  try {
    return await devFetch(
      `/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(opts.backingNamespace) }/projectroletemplatebindings/${ encodeURIComponent(opts.bindingName) }`,
      {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/merge-patch+json' },
        body:    JSON.stringify({ roleTemplateName: opts.roleTemplateName }),
      },
    );
  } catch (e: Json) {
    const status = Number(e?.status ?? 0);

    if (status !== 400 && status !== 405 && status !== 422) {
      throw e;
    }
    const created = await createMemberBinding({
      projectId:        opts.projectId,
      userId:           opts.userId,
      principalId:      opts.principalId,
      roleTemplateName: opts.roleTemplateName,
    });

    await deleteMemberBinding({ backingNamespace: opts.backingNamespace, bindingName: opts.bindingName }).catch(() => {});

    return created;
  }
}

/** List the current person's live hooks (GET /me/hooks). */
export async function listMyHooks(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks`, { timeoutMs: 10_000 });
}

/** Read one of the current person's live hooks (GET /me/hooks/:id). */
export async function getMyHook(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, { timeoutMs: 10_000 });
}

/** Read version history for one of the current person's live hooks (GET /me/hooks/:id/versions). */
export async function getMyHookVersions(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/versions`, { timeoutMs: 10_000 });
}

/** Read the current person's hook runtime statuses (GET /me/hooks/status). */
export async function getMyHooksStatus(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/status`, { timeoutMs: 10_000 });
}

/** Save a live hook for the current person (PUT /me/hooks/:id). */
export async function putMyHook(id: string, payload: Record<string, unknown>): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, {
    method: 'PUT',
    body:   JSON.stringify(payload),
  });
}

/** Delete one of the current person's live hooks (DELETE /me/hooks/:id). */
export async function deleteMyHook(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, { method: 'DELETE' });
}

/** Enable or disable one of the current person's live hooks (POST /me/hooks/:id/enable|disable). */
export async function setMyHookEnabled(id: string, enabled: boolean): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ enabled }),
  });
}

/** Restore an earlier version of one of the current person's live hooks (POST /me/hooks/:id/restore). */
export async function restoreMyHookVersion(id: string, version: number): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/restore`, {
    method: 'POST',
    body:   JSON.stringify({ version }),
  });
}

/** Report a hook's client-side compile/mount/runtime status (POST /me/hooks/:id/status). */
export async function reportMyHookStatus(id: string, status: Record<string, unknown>): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/status`, {
    method: 'POST',
    body:   JSON.stringify(status),
  });
}

/** Open or ensure the current person's private hooks workspace (POST /me/hooks/workspace). */
export async function openMyHooksWorkspace(opts: { hookId?: string; prompt?: string } = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/workspace`, {
    method: 'POST',
    body:   JSON.stringify(opts),
  });
}

/** Toggle cluster-wide hooks enablement (PATCH /settings, admin-only). */
export async function setClusterHooksEnabled(enabled: boolean): Promise<Json> {
  return devFetch(`${ DEV_API }/settings`, {
    method: 'PATCH',
    body:   JSON.stringify({ hooksEnabled: enabled }),
  });
}

/** Fetch Workbench's stock source for a page path when creating an unstable copy (`W-10`, GET /hooks/stock/:path). */
export async function getHookStockSource(routePath: string): Promise<Json> {
  const clean = String(routePath || '').replace(/^\/+|\/+$/g, '');

  return devFetch(`${ DEV_API }/hooks/stock/${ encodeURIComponent(clean) }`, { timeoutMs: 10_000 });
}

/** Cluster-wide hooks summary count for Settings → Hooks (`GET /people/hooks-summary`, admin-only, `S-6`). */
export async function getHooksSummary(): Promise<Json> {
  return devFetch(`${ DEV_API }/people/hooks-summary`, { timeoutMs: 10_000 });
}

/** Metadata-only list of one person's hooks for Settings → People (`GET /people/:id/hooks`, admin-only, `S-6`). */
export async function getPersonHooks(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks`, { timeoutMs: 10_000 });
}

/** Admin turn off or turn back on one hook for a person with a required reason (`S-12`, `D10`). */
export async function adminSetPersonHookEnabled(
  userId: string,
  hookId: string,
  enabled: boolean,
  reason: string,
): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks/${ encodeURIComponent(hookId) }/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ reason }),
  });
}

/** Admin turn off or turn back on all hooks for a person with a required reason (`S-12`). */
export async function adminSetPersonAllHooksEnabled(
  userId: string,
  enabled: boolean,
  reason: string,
): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ reason }),
  });
}
