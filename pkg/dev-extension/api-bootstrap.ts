/**
 * Cluster bootstrap, installers, reconcilers, health probes, and release-pin guards.
 * Split out of api.ts and re-exported there so existing callers keep working unchanged.
 */
import { CHANNEL } from './channel';
import {
  setInstallStep, noteInstallStateProblem, markInstallStarted, markInstallCompleted, markDevApiReachable, registerInstallRetry, installState, resolveClusterChecked, markNoAccess,
  resolveServicesInstalled, setupRunning,
  markInstallWriting, verifyInstallNow, markFinish, finishOfHealth, markKept, keptRow,
} from './install-state';
import { resetUiAggReadRoad } from './ui-aggregator-write.mjs';
import { WORKSPACE_API_FILES } from './workspace-api';
import { EXT_API_SERVER } from './ext-api.generated';
import { extApiObjects, EXT_API_NAME, EXT_API_INSTALLATIONS } from './ext-api-install.mjs';
import {
  uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER, UI_AGG_AGGREGATE_LABEL,
} from './ui-aggregator-install.mjs';
import {
  UI_AGG_NAME, UI_AGG_APISERVICE, UI_AGG_CALLERS, UI_AGG_GROUP, UI_AGG_SERVICE_PORT, UI_AGG_STATE_PATH, UI_AGG_SCALERS, UI_AGG_READERS, UI_AGG_WRITERS,
  UI_AGG_KUBE_WRITERS, UI_AGG_STREAMERS, UI_AGG_GROUP_VERSION,
} from './ui-aggregator-api/names.mjs';
import {
  NODE_AGENT, NODE_BROWSER, nodeUsersOnPod, nodeUsersMissing,
} from './node-folders.mjs';
import { UI_AGG_SERVER } from './ui-aggregator-api.generated';
import { setReleasePinProbe } from './page-calls';
import { AGENT_SEED } from './agent-seed.generated';
import { HOLDER_LEASE_NAME } from './dev-api/holder-lease.mjs';
import { LIVE_PLUGIN_NAMESPACE, LIVE_PLUGIN_RULES } from './live-plugin.mjs';
import { note, log } from './dev-log.mjs';
import {
  RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, releasePinOf, releasePinUnread, releasePinStops, releasePinLine, releasePinHere, releaseRecordRecentlyAbsent, noteReleaseRecordAbsent,
} from './release-pin.mjs';
import {
  DEV_POD_NAMESPACE as POD_NAMESPACE, DEV_POD_SERVED, LABEL_WORKSPACE, workspaceRoot, APP_INSTANCE,
} from './config/constants';
import { meRecordFinishForm } from './me-record.mjs';
import {
  SHARED_BROWSER_PROBES, sharedBrowserDeploymentNext, sharedBrowserInUse, sharedBrowserTurn,
} from './shared-browser-install.mjs';
import {
  SERVICE_LOOK_MS, SERVICE_READINESS, SERVICE_REQUESTS, SERVICE_REQUESTS_ANNOTATION, podWaitsForRoom, serviceAsksInFull, serviceRequestNext, serviceRequestsOf, serviceRequestsRecord, serviceRoom,
} from './service-requests.mjs';
import {
  activeBase, clusterBase, CREDENTIALS_SECRET, DEFAULT_CLUSTER, DEV_API, DEV_SYSTEM_NAMESPACE, devFetch, GITHUB_BROWSER_CDP, GITHUB_BROWSER_IMAGE, GITHUB_BROWSER_NAME, GLOBAL_SERVICE_ACCOUNT, lastMeStatus, meNow, readClusters, readMe,
} from './api';
import type { Json, Store } from './api';

// The node hostPath for its profile: NODE_BROWSER (node-folders.mjs). On a cluster that had the
// extension-studio `browser`, the folder that one used, so the github.com login a person signed in once
// carried the move with no re-sign-in. Only one Chromium may use it at a time.
// Opens github.com on start (where a human signs in), with CDP on 127.0.0.1:9222 (cdp-proxy then
// exposes it on the pod IP). The flags are the linuxserver/chromium container's own, and --keep-alive-for-test: Chromium
// ends with its last window without it, and agents close windows (checked on Chromium 156, 2026-12-15).
const GITHUB_BROWSER_CHROME_CLI = 'https://github.com/ --no-first-run --start-maximized --disable-infobars --disable-session-crashed-bubble --hide-crash-restore-bubble --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --allow-insecure-localhost --ignore-certificate-errors --remote-debugging-port=9222 --allow-running-insecure-content --keep-alive-for-test';

/** Where the dev server's pod lives, which is the pod the global terminals attach to. */
const DEV_POD_NAMESPACE = POD_NAMESPACE;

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
async function ensureRules(type: string, name: string, body: Json, base = activeBase()): Promise<void> {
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
  // One of another cluster says which: a right refused there is not refused here (V85).
  const what = [base.replace(/^\/k8s\/clusters\/(local$)?/, ''), `${ type }/${ name }`].filter(Boolean).join(': ');
  const existing = await devFetch(path).catch(() => null);

  if (!existing) {
    try {
      await devFetch(`${ base }/v1/${ type }`, {
        method: 'POST',
        body:   JSON.stringify({ ...body, metadata: { ...body.metadata, labels: stampedLabels(body.metadata?.labels) } }),
      });
      noteInstall(what, null);
    } catch (e: any) {
      noteFailed(what, e);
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
      noteInstall(what, null);
    } catch (e: any) {
      noteFailed(what, e);
    }
  } else {
    // As it should be by now, whoever wrote it: an earlier refusal is over.
    noteInstall(what, null);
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

  // During a fresh setup, pods and ui-aggregator-api are still starting; install-readiness.ts probes once they are Ready.
  if (!setupRunning()) {
    resetUiAggReadRoad();
    await probeDevApiHealth();
  }
  await verifyInstallNow();
  markInstallCompleted();
  // ── end onboarding ──
}

/** Whether dev-api refused this page the missing record: not asked again before Retry setup, however often it probes. */
let adoptRefused = false;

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
  let me = await readMe(!!installState.finish);
  let form = meRecordFinishForm(me) || meNow.finish;

  // Set up, and nobody's record: a setup that ended without its last step, which locks everybody out. `needed` is an
  // older dev-api's, which refuses it: the one that comes with this version says `setup` instead.
  // Not while another administrator's setup is running, which this page may not know: the shared agent goes to whoever is
  // adopted first, and nothing puts that right afterwards.
  if (form === 'setup' && installState.admin && installState.setUp && !installState.setupStartedAt && (!adoptRefused || installState.retrying)) {
    const { adoptInstaller, setupEnded } = await import('./install-setup');

    if (await setupEnded()) {
      if (keptRow()?.status !== 'failed' || installState.retrying) {
        markKept('running');
      }
      await adoptInstaller().catch(() => undefined);
      adoptRefused = keptRow()?.status === 'failed';
      me = await readMe();
      form = meRecordFinishForm(me) || meNow.finish;
    }
  } else if (me && !form && installState.finish === 'whose') {
    // Another administrator answered while this page asked: who, for the last card.
    await import('./install-setup').then(({ adoptInstaller }) => adoptInstaller()).catch(() => undefined);
  }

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

  if (me || form) {
    markFinish(form);
    markDevApiReachable(true);

    return true;
  }
  if (meNow.known) {
    markNoAccess();
  } else {
    markDevApiReachable(false, Math.max(lastMeStatus(), 0));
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

/**
 * Record a write that failed. One somebody else made first (409) is success: installers start together and several
 * make `dev-system`, so counting it would have every clean install report failures it did not have.
 */
function noteFailed(what: string, e: Json) {
  const why = String(e?.message || e);

  noteInstall(what, Number(e?.status) === 409 || /409|already ?exists/i.test(why) ? null : why.slice(0, 200));
}

export async function ensureDevNamespace(base = activeBase()): Promise<void> {
  await ensure('namespaces', null, DEV_SYSTEM_NAMESPACE, {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   { name: DEV_SYSTEM_NAMESPACE },
  }, base);
}

async function ensure(type: string, namespace: string | null, name: string, body: Json, base = activeBase()): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  const path = namespace ? `${ base }/v1/${ type }/${ namespace }/${ name }` : `${ base }/v1/${ type }/${ name }`;
  // One of another cluster says which: a right refused there is not refused here (V85).
  const what = [base.replace(/^\/k8s\/clusters\/(local$)?/, ''), `${ type }/${ name }`].filter(Boolean).join(': ');
  const existing = await devFetch(path).catch(() => null);

  if (existing) {
    noteInstall(what, null);

    return;
  }

  const asks = type === 'apps.deployments' && await requestInBody(name, body, base);

  try {
    await devFetch(`${ base }/v1/${ type }`, { method: 'POST', body: JSON.stringify(body) });
    noteInstall(what, null);
    if (asks) {
      lookForRoom(String(namespace), name, base);
    }
  } catch (e: any) {
    noteFailed(what, e);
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
   * shared Claude login. Older releases bound those roles and a page that made them again would
   * restore cluster-wide privileges on every load.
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

    if (releaseRecordRecentlyAbsent()) {
      const pin = releasePinUnread({ status: 404 }) as ReleasePin;

      releasePinKnown = pin;
      releasePinRead = Promise.resolve(pin);

      return releasePinRead;
    }
    releasePinRead = devFetch(`${ clusterBase(DEFAULT_CLUSTER) }/v1/configmaps/${ RELEASE_PIN_NAMESPACE }/${ RELEASE_PIN_NAME }`)
      .then((configMap) => {
        noteReleaseRecordAbsent(false);

        return releasePinOf(configMap) as ReleasePin;
      }, (e: Error) => {
        if (Number((e as Json)?.status) === 404) {
          noteReleaseRecordAbsent(true);
        }

        return releasePinUnread(e) as ReleasePin;
      })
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
  noteReleaseRecordAbsent(false);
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
async function rollWorkspaceApi(namespace: string, base = activeBase()): Promise<void> {
  await rollDeployment(namespace, API_NAME, base);
}

let nodeRoomRead: { base: string; at: number; room: Promise<Json> } | null = null;

/** The room on a cluster's node (service-requests.mjs), read once for a load's writes, which take from it as they go. */
export function nodeRoom(base: string): Promise<Json> {
  if (nodeRoomRead?.base !== base || Date.now() - nodeRoomRead.at > SERVICE_LOOK_MS) {
    nodeRoomRead = {
      base, at: Date.now(), room: devFetch(`${ base }/v1/nodes?exclude=metadata.managedFields&exclude=status.images`).then((list) => serviceRoom(list?.data), () => null),
    };
  }

  return nodeRoomRead.room;
}

/** The container of a service's Deployment that Workbench made: `api`, or the browser's, named as its Deployment is. */
function serviceContainer(deployment: Json, name: string): Json {
  return (deployment?.spec?.template?.spec?.containers || []).find((c: Json) => c?.name === 'api' || c?.name === name);
}

/** What a service's next pod is to ask of the node, or undefined to leave it (service-requests.mjs, serviceRequestNext). */
async function requestNext(name: string, live: Json, base: string, how: { rolling?: boolean; alone?: boolean; waits?: boolean } = {}): Promise<Json> {
  const container = SERVICE_REQUESTS[name] && serviceContainer(live, name);

  // Nothing to raise between releases, so the node is not read.
  if (!container || (!how.rolling && !how.waits && serviceAsksInFull(live))) {
    return undefined;
  }

  return serviceRequestNext({
    name, object: live, resources: container.resources, room: how.waits ? null : await nodeRoom(base), ...how,
  });
}

/** Whether a service's new pod found no room on the node. Its pods are read only when one of them is not up. */
async function waitsForRoom(namespace: string, name: string, live: Json, base: string): Promise<boolean> {
  if (!live?.status?.unavailableReplicas) {
    return false;
  }
  const pods = await devFetch(`${ base }/api/v1/namespaces/${ namespace }/pods?labelSelector=app%3D${ name }`).catch(() => null);

  return (pods?.items || []).some((pod: Json) => pod?.metadata?.labels?.app === name && podWaitsForRoom(pod));
}

/** Have a service's Deployment about to be made ask for what the node has room for; whether it asks for anything. */
async function requestInBody(name: string, body: Json, base: string): Promise<boolean> {
  const request = await requestNext(name, body, base);

  if (request) {
    serviceContainer(body, name).resources = { requests: serviceRequestsOf(request) };
    body.metadata.annotations = { ...(body.metadata.annotations || {}), [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) };
  }

  return !!request;
}

/** The roll above, for any Deployment this page runs from a source ConfigMap: dev-api's, external-services-api's. */
async function rollDeployment(namespace: string, name: string, base = activeBase()): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  const spec = {
    strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
    template: { metadata: { annotations: { [RESTART_ANNOTATION]: new Date().toISOString(), [SOURCE_ANNOTATION]: OUR_VERSION } } },
  };
  /*
   * What the pod asks of the node and how long its readiness waits go with the roll, so a release replaces it once. In a
   * strategic merge, which finds the container by its name: a merge patch would have to send every container back, and
   * lose what changed since the read. Only for a container that is there, since a name that is not would be added.
   */
  const live = await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }`).catch(() => null);
  const container = serviceContainer(live, name);
  const request = await requestNext(name, live, base, { rolling: true });
  const write = container ? patchContainer(namespace, name, base, { name: container.name, readinessProbe: SERVICE_READINESS[name] }, request, spec) : devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ spec }),
  });
  const rolled = await write.then(() => true).catch((e: Json) => (Number(e?.status) === 404 ? null : false));

  if (rolled) {
    if (request?.cpu) {
      lookForRoom(namespace, name, base);
    }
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

/** One container of a service's Deployment changed by name, with what it asks of the node (`request`, undefined for no change) and its record. */
async function patchContainer(namespace: string, name: string, base: string, container: Json, request: Json, spec: Json = {}): Promise<Json> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  const resources = request && { resources: { requests: serviceRequestsOf(request) } };

  return devFetch(`${ base }/apis/apps/v1/namespaces/${ namespace }/deployments/${ name }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
    body:    JSON.stringify({
      ...(request ? { metadata: { annotations: { [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) } } } : {}),
      spec: { ...spec, template: { ...spec.template, spec: { containers: [{ ...container, ...resources }] } } },
    }),
  });
}

/** Look once more after a write that asked for room: a new pod that found none is made to ask for nothing. */
function lookForRoom(namespace: string, name: string, base: string): void {
  setTimeout(() => {
    fitDeployment(namespace, name, base, null, true).catch(() => undefined);
  }, SERVICE_LOOK_MS);
}

/**
 * A service already on this release's source, asking for what the node has room for now (service-requests.mjs): more
 * than when it was rolled, when there is; nothing, when its new pod waits for room while the old one serves. `look`
 * is that second case alone. Each change replaces the pod, the new one Ready before the old one goes.
 */
async function fitDeployment(namespace: string, name: string, base: string, read: Json = null, look = false): Promise<void> {
  const live = read || await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }`).catch(() => null);
  const waits = await waitsForRoom(namespace, name, live, base);
  const request = look && !waits ? undefined : await requestNext(name, live, base, { waits });

  if (!request) {
    return;
  }
  const what = `apps.deployments/${ name } requests`;

  await patchContainer(namespace, name, base, { name: serviceContainer(live, name).name }, request).then(() => {
    noteInstall(what, null);
    if (waits) {
      note('install', `${ name } found no room on the node, so it asks for none until tomorrow`);
    } else {
      lookForRoom(namespace, name, base);
    }
  }, (e: Json) => noteFailed(what, e));
}

/**
 * Finish a roll a closed tab left undone: when this load wrote nothing but the source holds this release's, roll the
 * service unless its pod template says its pods were rolled onto this release (`SOURCE_ANNOTATION`). Ordered by version
 * as ensureRules is: a later release's roll is left alone unless the release pin names this release, and a pin naming
 * another release holds the source back before it is ever counted as held.
 */
async function rollOntoSource(namespace: string, name: string, base = activeBase()): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live' || !sourcesHeld.has(sourceKey(base, namespace, name))) {
    return;
  }
  // Held means the source's own pin let it be, so this is the same answer, asked as every version-ordered installer asks.
  if (await installPinned(`configmaps/${ name }`)) {
    return;
  }
  const live = await devFetch(`${ base }/v1/apps.deployments/${ namespace }/${ name }?exclude=metadata.managedFields`).catch(() => null);
  const rolledFor = String(live?.spec?.template?.metadata?.annotations?.[SOURCE_ANNOTATION] || '');

  // None yet (`ensure` makes it, marked), or a later release's.
  if (!live || (rolledFor && laterThan(rolledFor, OUR_VERSION) && !pinnedHere())) {
    return;
  }
  if (rolledFor === OUR_VERSION) {
    await fitDeployment(namespace, name, base, live);
  } else {
    await rollDeployment(namespace, name, base);
  }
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
async function reconcileApiMounts(namespace: string, base = activeBase()): Promise<void> {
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
  }).catch((e: Json) => noteFailed(what, e));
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
async function dropSecretOwnerEnv(namespace: string, base = activeBase()): Promise<void> {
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
    noteInstall(`configmaps/${ name }`, null);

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
    }).then(() => {
      sourcesHeld.add(sourceKey(base, namespace, name));
      noteInstall(`configmaps/${ name }`, null);
    }).catch((e: any) => noteFailed(`configmaps/${ name }`, e));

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
  // This release's source over `over`, what was read. Stamped with the label the slim read above looks for, and
  // stripped of the `last-applied-configuration` annotation: kubectl wrote that once and every PUT since has carried
  // it forward, so the object has been storing a 204KB copy of itself in its own metadata - paid for on every read,
  // and twice over in etcd.
  const put = (over: any) => {
    const metadata = { ...over.metadata, labels: { ...(over.metadata?.labels || {}), ...labels, [VERSION_LABEL]: OUR_VERSION } };

    delete (metadata.annotations || {})['kubectl.kubernetes.io/last-applied-configuration'];

    return devFetch(url, { method: 'PUT', body: JSON.stringify({ ...over, metadata, data }) }).then(() => noteInstall(`configmaps/${ name }`, null));
  };

  // Under a pin naming this release, a later release's stamp over this release's own keys is put right too: the label
  // is what the runner's checks and every other tab read, and nothing else would ever move it back.
  if (changed || (pinnedHere() && laterThan(stamped, OUR_VERSION))) {
    // Key by key: the apiserver hands the keys back sorted, so comparing the two objects as
    // JSON said "changed" on every load - and deleted the pod every time, which is where the
    // minute of "no endpoints available" after every dashboard load came from.
    // Held once written, the label alone included (rollOntoSource sees to the pods); taken back if the write fails.
    sourcesHeld.add(sourceKey(base, namespace, name));
    const written = await put(existing).then(() => true).catch(async(e: any) => {
      if (e?.status === 409) {
        return afterConflict();
      }

      return notWritten(e);
    });

    // The label alone put right is no new source, so nothing is rolled for it.
    return written && changed;
  }

  /**
   * Another tab wrote it between this one's read and its write (409): six tabs on a new release load at once (N=2).
   * Read again. Already this release's, or a later one's: nothing to do, and that tab rolls the pods. Else one more
   * write, over what is there now. A conflict is the tabs taking turns, never a failure: never said as one.
   */
  async function afterConflict(): Promise<boolean> {
    const now = await devFetch(url).catch(() => null);
    const there = String(now?.metadata?.labels?.[VERSION_LABEL] || '');

    if (now && (there === OUR_VERSION || (laterThan(there, OUR_VERSION) && !pinnedHere()))) {
      if (there !== OUR_VERSION) {
        sourcesHeld.delete(sourceKey(base, namespace, name));
      }

      return false;
    }
    if (!now) {
      sourcesHeld.delete(sourceKey(base, namespace, name));

      return false;
    }

    return put(now).then(() => true).catch((e: any) => {
      if (e?.status === 409) {
        sourcesHeld.delete(sourceKey(base, namespace, name));

        return false;
      }

      return notWritten(e);
    });
  }

  function notWritten(e: any): boolean {
    sourcesHeld.delete(sourceKey(base, namespace, name));
    // Said, and nothing rolled: a write that failed left the old source in place, and rolling
    // dev-api onto it again on every load is a restart a page for nothing. 0.3.766's source
    // was over the 1 MiB Rancher's proxy accepts and did exactly that, silently.
    console.error(`[dev] ${ name }'s source for ${ OUR_VERSION } could not be written, so ${ name } was left as it is: ${ e?.message || e }`); // eslint-disable-line no-console
    noteFailed(`configmaps/${ name }`, e);

    return false;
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
  const base = cluster ? clusterBase(cluster) : activeBase();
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
      // The groups one person is in, for somebody given Workbench through a Rancher group. Asked by name, never listed.
      { apiGroups: ['management.cattle.io'], resources: ['userattributes'], verbs: ['get'] },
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
      // How much of this Rancher is in use (dev-api/capacity.mjs): the nodes, and each kubelet's figures, read from the
      // kubelet itself. `nodes/stats` and never `nodes/proxy`, which would let its holder run commands in any pod.
      { apiGroups: [''], resources: ['nodes'], verbs: ['get', 'list'] },
      { apiGroups: [''], resources: ['nodes/stats'], verbs: ['get'] },
      // The same module lowers the processor limit of the largest workspaces while the machine is full, and puts it
      // back: a pod changed in place, not restarted. Cluster-wide, because a workspace's namespace is made at any time.
      { apiGroups: [''], resources: ['pods/resize'], verbs: ['patch'] },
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
      // is. No `escalate` or `bind`: both Roles grant only what this role and `edit` grant dev-api cluster-wide (reads,
      // and the proxy to the person's browser), so the apiserver lets it make and bind them. With `escalate` on those names it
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
  await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, `${ API_NAME }-edit`, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRoleBinding',
    metadata:   { name: `${ API_NAME }-edit` },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'edit' },
    subjects:   [{ kind: 'ServiceAccount', name: API_NAME, namespace }],
  });

  const usersOnPod = nodeUsersOnPod();

  await ensureApi('apps.deployments', namespace, API_NAME, {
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
            readinessProbe: { httpGet: { path: '/', port: API_PORT }, ...SERVICE_READINESS[API_NAME] },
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

  await ensureApi('services', namespace, API_NAME, {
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
    noteFailed(`${ type }/${ name }`, e);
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
async function ensureTemplate(namespace: string, name: string, body: Json, base = activeBase()): Promise<boolean> {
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
    // What it asks of the node is no difference by itself: fitDeployment changes it, and an administrator may.
    if (Object.keys(running[i]?.resources || {}).length) {
      container.resources = running[i].resources;
    }
  }
  if (templateHolds(live.spec?.template, template)) {
    return false;
  }
  const request = await requestNext(name, live, base, { rolling: true });

  if (request) {
    serviceContainer({ spec: { template } }, name).resources = { requests: serviceRequestsOf(request) || {} };
  }
  // The live template's annotations (the last roll's stamp) stay: what changes is what the release says. A rewrite rolls
  // the pods onto the source this release holds, so it is marked as one (SOURCE_ANNOTATION).
  const annotations = { ...(live.spec.template.metadata?.annotations || {}), ...sourceAnnotations(base, namespace, name) };

  template.metadata = { ...template.metadata, ...(Object.keys(annotations).length ? { annotations } : {}) };
  try {
    await devFetch(url, {
      method: 'PUT',
      body:   JSON.stringify({
        ...live,
        metadata: {
          ...live.metadata,
          labels: { ...(live.metadata?.labels || {}), [VERSION_LABEL]: OUR_VERSION },
          ...(request ? { annotations: { ...(live.metadata?.annotations || {}), [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) } } : {}),
        },
        spec: { ...live.spec, template },
      }),
    });
    noteInstall(`apps.deployments/${ name }`, null);
    if (request?.cpu) {
      lookForRoom(namespace, name, base);
    }

    return true;
  } catch (e: any) {
    noteFailed(`apps.deployments/${ name }`, e);

    return false;
  }
}

/**
 * external-services-api: every outside service, and the tokens it uses them with. Since step B1 it
 * is GitHub's - the token, the client, the GitHub store - and since B2 Jira's and Confluence's, and
 * dev-api reaches all three only through it (ext-api/server.mjs); since B3 it also answers a
 * workspace's git and gh with their GitHub credentials. Installed here, beside dev-api and by the
 * same page load, as dev-api is: a ConfigMap holding its bundled source with the version label, a
 * ServiceAccount, the RBAC it needs (a Role to read the cluster's settings, a ClusterRole to review a
 * caller's token, and one to read whose a workspace is and who shares it), a Deployment, and a ClusterIP
 * Service. The bodies are ext-api-install.mjs's. Its Deployment's pod template is kept this release's since
 * multi-user P1's verification (ensureTemplate); everything else is made once.
 *
 * Quiet, like everything else this extension installs, and recorded the same way (`ensure`).
 */
export async function ensureExternalServicesApi(cluster = ''): Promise<void> {
  const namespace = DEV_SYSTEM_NAMESPACE;
  // Named, not taken from BASE: see ensureWorkspaceApi.
  const base = cluster ? clusterBase(cluster) : activeBase();
  const objects = extApiObjects({ namespace, workspacesHostPath: WORKSPACES_HOST_PATH });

  await ensureDevNamespace(base);

  // Its identity and its rights before its source and its pod: a new pod without a right it needs answers "ask again" to
  // whoever needs that (V85). The rules are kept current (ensureRules); the bindings are made once.
  await ensure('serviceaccounts', namespace, EXT_API_NAME, objects.serviceAccount, base);
  await ensureRules('rbac.authorization.k8s.io.clusterroles', EXT_API_NAME, objects.clusterRole, base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, EXT_API_NAME, objects.clusterRoleBinding, base);
  await ensureRules('rbac.authorization.k8s.io.roles', `${ namespace }/${ EXT_API_NAME }`, objects.role, base);
  await ensure('rbac.authorization.k8s.io.rolebindings', namespace, EXT_API_NAME, objects.roleBinding, base);
  // Step B3: reading a workspace's Installation, to answer its credential helper as its owner. Its
  // own ClusterRole, which an older tab does not know and so never rewrites (ext-api-install.mjs).
  await ensureRules('rbac.authorization.k8s.io.clusterroles', EXT_API_INSTALLATIONS, objects.installationsRole, base);
  await ensure('rbac.authorization.k8s.io.clusterrolebindings', null, EXT_API_INSTALLATIONS, objects.installationsBinding, base);

  // The source next, since a Deployment naming an absent ConfigMap never starts; rolled only when
  // this tab wrote it (ensureSourceConfigMap). An upgraded install's Deployment then gets this release's
  // template (ensureTemplate), which rolls it onto the new source as well, so it is not rolled twice.
  await noteStampedOnly(base, namespace, EXT_API_NAME, { 'server.mjs': EXT_API_SERVER }).catch(() => undefined);
  const sourced = await ensureSourceConfigMap(base, namespace, EXT_API_NAME, objects.labels, { 'server.mjs': EXT_API_SERVER, version: OUR_VERSION });

  if (!await ensureTemplate(namespace, EXT_API_NAME, objects.deployment, base) && sourced) {
    await rollDeployment(namespace, EXT_API_NAME, base);
  } else if (!sourced) {
    await rollOntoSource(namespace, EXT_API_NAME, base);
  }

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
 * a Service. The login lives on a node hostPath, so it survives the pod and carried over the move. A Deployment that is
 * already there is then given this release's probes and flags.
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
  const cmUrl = `${ activeBase() }/v1/configmaps/${ namespace }/${ cmName }`;
  const existing = await devFetch(cmUrl).catch(() => null);

  if (!existing) {
    await devFetch(`${ activeBase() }/v1/configmaps`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name: cmName, labels }, data,
      }),
    }).then(() => noteInstall(`configmaps/${ cmName }`, null)).catch((e: any) => noteFailed(`configmaps/${ cmName }`, e));
  } else if (existing.data?.['cdp-proxy'] !== GITHUB_BROWSER_CDP_PROXY || existing.data?.['stream-keepalive'] !== GITHUB_BROWSER_KEEPALIVE) {
    await devFetch(cmUrl, { method: 'PUT', body: JSON.stringify({ ...existing, data }) })
      .then(() => noteInstall(`configmaps/${ cmName }`, null)).catch((e: any) => noteFailed(`configmaps/${ cmName }`, e));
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
            // A container with no Chromium restarts, where it used to stay Running: the profile is on the node, so the
            // GitHub sign-in is kept.
            ...SHARED_BROWSER_PROBES,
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
  await ensureGithubBrowserCurrent();
}

let githubBrowserTimer: ReturnType<typeof setTimeout> | null = null;
/** When a read last found nobody using the browser, for the second one that has to agree (sharedBrowserTurn). */
let githubBrowserQuietAt = 0;

/**
 * An existing shared browser given this release's probes and Chromium flags (shared-browser-install.mjs) and a request
 * for room on the node (service-requests.mjs), in the version order the other installers keep. It replaces the pod
 * once, so it waits until two reads a minute apart find nobody using the browser, asking again every few minutes while
 * this page is open; a page opened later asks for itself.
 */
async function ensureGithubBrowserCurrent(): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  const what = `apps.deployments/${ GITHUB_BROWSER_NAME }`;

  if (await installPinned(what)) {
    return;
  }
  const path = `${ activeBase() }/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }/${ GITHUB_BROWSER_NAME }`;
  const live = await devFetch(path).catch(() => null);
  const stamped = String(live?.metadata?.labels?.[VERSION_LABEL] || '');

  // A later release's Deployment is left alone, unless the pin names this release: then it is put back.
  if (!live || (stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere())) {
    return;
  }
  // Its pod is replaced by one made after it is gone, so one that finds no room leaves no browser: that one is changed
  // now, since nobody can be using it.
  if (await waitsForRoom(DEV_SYSTEM_NAMESPACE, GITHUB_BROWSER_NAME, live, activeBase())) {
    await fitDeployment(DEV_SYSTEM_NAMESPACE, GITHUB_BROWSER_NAME, activeBase(), live, true);

    return;
  }
  const request = await requestNext(GITHUB_BROWSER_NAME, live, activeBase(), { alone: true });
  const next = sharedBrowserDeploymentNext(live, {
    name: GITHUB_BROWSER_NAME, chromeCli: GITHUB_BROWSER_CHROME_CLI, requests: request && serviceRequestsOf(request),
  });

  if (!next) {
    return;
  }
  if (request) {
    next.metadata = { ...next.metadata, annotations: { ...(next.metadata?.annotations || {}), [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) } };
  }
  const [browser, listing] = await Promise.all([
    devFetch(`${ DEV_API }/browser/contexts`, { timeoutMs: 15_000 }).catch(() => null),
    devFetch(`${ DEV_API }/agents/conversations`, { timeoutMs: 15_000 }).catch(() => null),
  ]);
  const using = sharedBrowserInUse({ browser, conversations: listing?.conversations, now: Date.now() });
  const turn = sharedBrowserTurn({ using, quietAt: githubBrowserQuietAt, now: Date.now() });

  githubBrowserQuietAt = turn.quietAt;
  if (!turn.replace) {
    note('shared browser', `its Deployment is changed once nobody is using the browser: ${ using || 'nobody is, asking once more in a minute' }`);
    if (githubBrowserTimer) {
      clearTimeout(githubBrowserTimer);
    }
    githubBrowserTimer = setTimeout(() => {
      ensureGithubBrowserCurrent().catch(() => undefined);
    }, turn.waitMs);

    return;
  }
  try {
    await devFetch(path, { method: 'PUT', body: JSON.stringify({ ...next, metadata: { ...next.metadata, labels: { ...(next.metadata?.labels || {}), [VERSION_LABEL]: OUR_VERSION } } }) });
    noteInstall(what, null);
    verifyInstallNow();
    if (request) {
      lookForRoom(DEV_SYSTEM_NAMESPACE, GITHUB_BROWSER_NAME, activeBase());
    }
  } catch (e: any) {
    noteFailed(what, e);
  }
}

/** Reset aggregator APIService retry counter (used by saveSecretsViaSteve fallback). */
export function resetUiAggRetries(): void {
  uiAggRetries = 0;
}
