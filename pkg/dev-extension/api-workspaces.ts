/**
 * Workspaces state, registrar list, CRUD, pod/log/service lookups, and housekeeping fallback.
 * Split out of api.ts and re-exported there so existing callers keep working unchanged.
 */
import { reactive } from 'vue';
import { installState } from './install-state';
import { adminAnswer } from './admin-hold.mjs';
import {
  uiAggReadOr, uiAggRegistrarOf, uiAggStatusesOf, UI_AGG_WORKSPACES_PATH, UI_AGG_STATUSES_PATH,
} from './ui-aggregator-read.mjs';
import { notePageRead } from './page-calls';
import { identityOf, identityRow } from './workspace-identity.mjs';
import { browserFallbackDue } from './dev-api/housekeeping.mjs';
import { note } from './dev-log.mjs';
import { runningPods, forgetPod } from './pod-memo.mjs';
import {
  LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER, LABEL_ROLE,
  WORKSPACE_PORT_ANNOTATION, WORKSPACE_SCHEME_ANNOTATION, WORKSPACE_TITLE_ANNOTATION, DEFAULT_WORKSPACE_PORT, DEFAULT_WORKSPACE_SCHEME, PREVIEW_ANNOTATION,
  APP_INSTANCE,
} from './config/constants';
import {
  activeBase, activeCluster, clusterBase, DEFAULT_CLUSTER, DEV_API, DEV_SYSTEM_NAMESPACE, devFetch, podExecOnce, WORKSPACE_CONTAINER,
} from './api';
import type {
  DevService, DevWorkspace, Json, Store, WorkspaceIdentity, WorkspaceState,
} from './api';

const WORKSPACE_FILTER = `filter=metadata.labels[${ LABEL_WORKSPACE }]`;
/** Kubernetes name rules, minus the parts a 63-character workspace name cannot reach. */
const NAME_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const MAX_NAME_LENGTH = 40;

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

/**
 * A person's workspace that dev-api's list does not have yet, from its setup alone: made so lately that nothing has
 * looked at it, so its page says that it starts rather than that it isn't here.
 */
export function workspaceFromSetup(setup: Json): DevWorkspace {
  const name = String(setup?.name || '');

  return {
    name,
    title:     String(setup?.title || ''),
    namespace: workspaceNamespace(name),
    cluster:   DEFAULT_CLUSTER,
    app:       '',
    role:      '',
    repo:      String(setup?.repo || '') || undefined,
    identity:  workspaceIdentity(name),
    port:      DEFAULT_WORKSPACE_PORT,
    scheme:    DEFAULT_WORKSPACE_SCHEME,
    preview:   false,
    state:     'starting',
    createdAt: String(setup?.requestedAt || ''),
    image:     '',
    replicas:  0,
    ready:     0,
    detail:    '',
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
 *
 * All of that is an administrator's to read. Anybody else has their row in dev-api's list (V74), and only for them this
 * can throw: a list that could not be read is not a workspace that is gone.
 */
export async function getWorkspace(name: string): Promise<DevWorkspace | null> {
  if (await adminAnswer() === false) {
    return listedWorkspace(name);
  }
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
    devFetch(`${ activeBase() }/v1/namespaces/${ namespace }`).catch(() => null),
    devFetch(`${ activeBase() }/v1/apps.deployments/${ namespace }`).catch(() => null),
    devFetch(`${ activeBase() }/v1/pods/${ namespace }`).catch(() => null),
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
 * A person's workspace, theirs or shared with them, as dev-api's list has it now: null when the list has no such row. It
 * throws when there was no list to look in, which a dev-api that has just started says with one nothing has checked yet.
 */
async function listedWorkspace(name: string): Promise<DevWorkspace | null> {
  const doc = await readRegistrarDoc();
  const rows = doc?.checkedAt ? takeRegistrar(doc) : null;

  if (!rows) {
    throw new Error('The list of workspaces could not be read.');
  }

  return rows.find((row) => row.name === name) || null;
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
  const { askWorkspace } = await import('./workspace-service');
  const answer = await askWorkspace({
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
export async function findPod(namespace: string, labels: Record<string, string>, own?: string, base = activeBase()): Promise<string | null> {
  return (await findRunningPod(namespace, labels, own, base))?.metadata?.name || null;
}

async function findRunningPod(namespace: string, labels: Record<string, string>, own?: string, base = activeBase()): Promise<Json | null> {
  // Bounded, because this is asked on the way to drawing a page and the answer can be "there is
  // no cluster to ask". Five seconds is longer than the local answer (tens of milliseconds) and
  // shorter than anybody waits for a page; a workspace that is simply slow to answer reads as
  // "no pod yet", which is what the next poll corrects.
  // A refusal is no answer about the pod, and is said as one.
  const pods = await devFetch(`${ base }/v1/pods/${ namespace }`, { timeoutMs: 5000 }).catch((e) => (e?.status === 403 ? Promise.reject(e) : null));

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
 * (pod-memo.mjs): it was a LIST before every exec. It throws only when the person may not read it (403).
 */
export async function workspacePod(name: string): Promise<string | null> {
  const namespace = workspaceNamespace(name);
  const pod = await runningPods.lookup(`${ activeBase() }|${ namespace }`, namespace, async() => {
    const found = await findRunningPod(namespace, { [LABEL_WORKSPACE]: name }, name);

    return found ? { name: found.metadata.name, startedAt: Date.parse(found.status?.startTime || '') || 0 } : null;
  });

  return pod?.name || null;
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
  const pods = await devFetch(`${ activeBase() }/v1/pods/${ namespace }`, { timeoutMs: 5000 }).catch(() => null);
  const pod = (pods?.data || []).filter((candidate: Json) => ownedByWorkspace(candidate, name))
    .sort((a: Json, b: Json) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')))[0] || null;

  if (!pod) {
    return { pod: null, events: [], logTail: '' };
  }
  const podName = pod.metadata?.name;
  const events = await devFetch(`${ activeBase() }/api/v1/namespaces/${ namespace }/events?fieldSelector=${ encodeURIComponent(`involvedObject.name=${ podName }`) }`, { timeoutMs: 5000 }).catch(() => null);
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
  const url = `${ activeBase() }/api/v1/namespaces/${ namespace }/pods/${ pod }/log?container=${ container }&tailLines=${ lines }&timestamps=false`;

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
  const services = await devFetch(`${ activeBase() }/v1/services/${ namespace }`).catch(() => null);
  const service = (services?.data || []).find((svc: Json) => svc.metadata?.name === namespace);

  if (!service) {
    return null;
  }

  return {
    name:     service.metadata?.name,
    port: service.spec?.ports?.[0]?.port,
  };
}

