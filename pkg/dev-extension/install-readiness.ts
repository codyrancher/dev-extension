// The install rows, read back from the cluster after an admin's install pass (install-onboarding F7, P2's R10 to R13):
// a row is ready when what it covers runs: the two namespaces, the permissions, each Deployment Available, the
// aggregator's APIService Available, the Apps Plus CRDs Established with the default template in them, the agent pod
// and the shared browser. Until then it is running, with what it is doing; a pod pulling its image is downloading,
// which is neither slow nor a fault (lap 3b); a pod's own reason, read from it and its events, becomes a failure in a
// person's words (install-messages.mjs); past twice its typical time with no known fault it is slow (install-phase.mjs).
//
// Admins only: it reads Deployments, pods, events, an APIService and CRDs, which nobody else may. Everybody else
// reads the same facts from dev-api's GET /system/health (status.ts).
import {
  devFetch, clusterBase, askUiAggregatorApiService, probeDevApiHealth, readMe, meNow, forgetSecretStore, DEV_SYSTEM_NAMESPACE, OUR_VERSION,
} from './api';
import { resetUiAggReadRoad } from './ui-aggregator-write.mjs';
import { releaseSetupHold } from './setup-hold.mjs';
import { CHANNEL } from './channel';
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { AGENT_NS, AGENT_OBJECT } from './pod';
import { serviceReadinessOf, serviceReadinessApiService } from './service-readiness.mjs';
import {
  installPodFailure, installRightRefused, installApiServiceFailure, installDownloadOf, installPodPull, installRowRetrying, installPodsRunningSince,
} from './install-messages.mjs';
import { installSetupReady } from './install-phase.mjs';
import { markerOf } from './install-situation.mjs';
import { DEFAULT_APP } from './config/constants';
import {
  installState, setInstallStep, markInstallWritten, registerInstallVerify, markFinish, keptRow,
} from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const LOCAL = clusterBase('local');

/** The Deployment behind each row, its pods' `app` label, and how a person names it. */
const SERVICE_ROWS: { step: string; namespace: string; name: string; service: string }[] = [
  {
    step: 'extApi', namespace: DEV_SYSTEM_NAMESPACE, name: 'external-services-api', service: 'The external services API',
  },
  {
    step: 'devApi', namespace: DEV_SYSTEM_NAMESPACE, name: 'dev-api', service: 'Workbench\'s API',
  },
  {
    step: 'uiAgg', namespace: DEV_SYSTEM_NAMESPACE, name: 'ui-aggregator-api', service: 'The API that Rancher serves for Workbench',
  },
  {
    step: 'agent', namespace: AGENT_NS, name: AGENT_OBJECT, service: 'The agent pod',
  },
  {
    step: 'browser', namespace: DEV_SYSTEM_NAMESPACE, name: 'github-browser', service: 'The shared browser',
  },
];

const APPS_PLUS_CRD_NAMES = ['apps.appsplus.io', 'appinstances.appsplus.io'];

/**
 * How often the rows are read again while any is still coming up, and for how long at that pace. Past it they are
 * still read, every half minute, while a setup is under way or a row is downloading: over a slow link a download takes
 * longer than fifteen minutes, and a page that stopped reading kept "did not start" through the kubelet's next try (lap 3b).
 */
const VERIFY_EVERY_MS = 10_000;
const VERIFY_FOR_MS = 15 * 60_000;
const VERIFY_SLOW_EVERY_MS = 30_000;

/** One object, null when it is not there (404), undefined when it could not be read. */
async function readOne(path: string): Promise<Json> {
  try {
    return await devFetch(`${ LOCAL }${ path }`, { timeoutMs: 8_000 });
  } catch (e: Json) {
    return Number(e?.status) === 404 ? null : undefined;
  }
}

async function readPods(namespace: string, app: string): Promise<Json[]> {
  const list = await readOne(`/v1/pods/${ namespace }?labelSelector=app%3D${ app }`);

  // Steve answers with every pod in the namespace whatever labelSelector says (api.ts, WORKSPACE_FILTER), so a row
  // would otherwise report another service's pod: the shared browser's row named dev-api's node:24.
  return (list?.data || []).filter((p: Json) => p?.metadata?.labels?.app === app);
}

/** A namespace's events, read once per pass: where an image pull's real cause is under its BackOff. */
async function readEvents(namespace: string): Promise<Json[]> {
  const list = await readOne(`/api/v1/namespaces/${ namespace }/events`);

  return list?.items || [];
}

/**
 * A row's state from one Deployment's readiness, its pods and what they download, keeping it running while its own
 * install step still runs. A download is not a fault: the row runs, saying what it downloads, until it is Ready or
 * the pull fails outright (install-messages.mjs installDownloadOf).
 */
function settleService(stepId: string, name: string, read: { state: string; reason: string; rolling?: boolean }, failure: Json, download: Json): void {
  const row = installState.steps.find((s) => s.id === stepId);

  if (!row) {
    return;
  }
  const downloaded = !!row.downloading && !download;

  if (read.state === 'ready' && !read.rolling) {
    markInstallWritten(name);
  }
  // One that runs without a right it needs (`failure`) is not ready: it refuses the people who need that.
  if (read.state === 'ready' && !failure) {
    setInstallStep(stepId, 'ready', read.rolling ? 'Running; moving onto the new release…' : 'Running', read.reason);
  } else if (download) {
    setInstallStep(stepId, 'running', download.pulling ? 'Downloading its image…' : 'Its download was interrupted; trying again…', download.interrupted || read.reason);
    row.downloading = download;
    row.failure = null;
  } else if (failure) {
    setInstallStep(stepId, 'failed', failure.what, failure.quote);
    row.failure = failure;
  } else if (read.state === 'down') {
    setInstallStep(stepId, 'failed', `Not running: ${ read.reason }`, read.reason);
    row.failure = null;
  } else if (read.state === 'missing' && row.status !== 'running') {
    setInstallStep(stepId, 'failed', `Not created. ${ installState.problems[`apps.deployments/${ name }`] || 'Retry setup to create it.' }`, installState.problems[`apps.deployments/${ name }`] || 'not created');
  } else {
    setInstallStep(stepId, 'running', read.reason ? `Waiting: ${ read.reason }` : 'Waiting for it to run…', read.reason);
    row.downloading = null;
  }
  // Its usual time counts from the end of its download, so a pod that starts after eleven minutes of it is not slow.
  if (downloaded && row.status === 'running') {
    row.startedAt = Date.now();
  }
}

/** Read every row once and set each from what the cluster says. Returns whether anything is still coming up. */
export async function readInstallReadiness(): Promise<boolean> {
  const [devSystem, devAgents] = await Promise.all([readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`), readOne(`/v1/namespaces/${ AGENT_NS }`)]);
  const cluster = installState.steps.find((s) => s.id === 'cluster');

  // Row 1's own failure (a refused dry run) is the Cluster check's to say; a read only confirms the namespaces.
  if (devSystem && devAgents && cluster?.status !== 'failed') {
    setInstallStep('cluster', 'ready');
  }
  if (devSystem) {
    const role = await readOne(`/v1/rbac.authorization.k8s.io.roles/${ DEV_SYSTEM_NAMESPACE }/claude-credentials`);

    if (role) {
      setInstallStep('rbac', 'ready', 'Roles and bindings made');
    }
  } else if (devSystem === null && installState.steps.find((s) => s.id === 'rbac')?.status !== 'pending') {
    setInstallStep('rbac', 'failed', `dev-system was not created. ${ installState.problems[`namespaces/${ DEV_SYSTEM_NAMESPACE }`] || '' }`.trim(), 'not created');
  }
  const events: Record<string, Json[]> = {
    [DEV_SYSTEM_NAMESPACE]: devSystem ? await readEvents(DEV_SYSTEM_NAMESPACE) : [],
    [AGENT_NS]:             devAgents ? await readEvents(AGENT_NS) : [],
  };

  await Promise.all(SERVICE_ROWS.map(async({
    step, namespace: ns, name, service,
  }) => {
    const row = installState.steps.find((s) => s.id === step);

    if (!row || row.status === 'pending') {
      return;
    }
    const [deployment, pods] = await Promise.all([readOne(`/v1/apps.deployments/${ ns }/${ name }`), readPods(ns, name)]);

    if (deployment === undefined) {
      return;
    }
    let read = serviceReadinessOf(deployment, pods);
    // Only an administrator's: anybody's page tries the installers, and is refused rights that are there.
    const unheld = installState.admin ? installRightRefused(installState.problems, { service, name }) : null;
    let failure = read.state === 'ready' ? unheld : installPodFailure({ pods, events: events[ns] } as Json, {
      service, version: OUR_VERSION, object: row.resourceLabel,
    });
    const download = read.state === 'ready' ? null : installDownloadOf(pods, events[ns], Date.now());

    // The aggregator is only of use once the apiserver routes to it.
    if (step === 'uiAgg' && read.state === 'ready') {
      const apiService = await readOne(`/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`);
      const api = apiService === undefined ? null : serviceReadinessApiService(apiService);

      if (api && api.state !== 'ready') {
        read = { state: api.state === 'down' ? 'down' : 'starting', reason: `APIService: ${ api.reason }`, rolling: false };
        // Unavailable past its typical time is a fault waiting will not fix (FailedDiscoveryCheck): said as one. The
        // time counts from when the APIService was made too, which over a slow link is long after the row started.
        const since = Math.max(row.startedAt || 0, Date.parse(apiService?.metadata?.creationTimestamp || '') || 0);

        failure = since && Date.now() - since > 2 * row.typicalMs ? installApiServiceFailure(apiService) : null;
        // Its pod is Ready and the APIService is not: an install on this page still waiting to make it asks now (P1).
        askUiAggregatorApiService();
      }
    }
    settleService(step, name, read, failure, download);
    // A Ready pod's program may not answer yet: the shared browser's Chromium starts tens of seconds after (lap 5's R2).
    row.runningSince = row.status === 'ready' ? installPodsRunningSince(pods) : 0;
    if (step === 'uiAgg' && read.state === 'ready') {
      resetUiAggReadRoad();
    }
  }));

  const apps = installState.steps.find((s) => s.id === 'apps');

  if (apps && apps.status !== 'pending') {
    const crds = await Promise.all(APPS_PLUS_CRD_NAMES.map((name) => readOne(`/v1/apiextensions.k8s.io.customresourcedefinitions/${ name }`)));

    if (crds.every((crd) => crd !== undefined)) {
      const established = crds.every((crd) => crd && (crd.status?.conditions || []).some((c: Json) => c.type === 'Established' && c.status === 'True'));
      // The templates themselves, through the API Kubernetes serves for the CRD: a type with no App in it is a
      // Rancher where no workspace can be made (P2's first fresh install found exactly that).
      const app = established ? await readOne(`/apis/appsplus.io/v1alpha1/apps/${ DEFAULT_APP }`) : null;

      if (established && app) {
        setInstallStep('apps', 'ready', 'Registered, with the workspace templates');
      } else if (established) {
        setInstallStep('apps', 'running', 'Waiting for Rancher to learn the new types, then making the templates…');
        apps.doing = 'Making the workspace templates';
      } else if (apps.status !== 'running') {
        setInstallStep('apps', 'failed', 'The Apps Plus CRDs are not registered, so no workspace template can be installed. Retry setup.', 'CRDs missing');
      }
    }
  }

  // Every row that holds the gate is ready: adopt the installing admin and stamp the marker before releasing the setup
  // hold and showing "Dev is installed." (R14) so background pollers and Continue never hit a 409 lock.
  if (installState.setupStartedAt && !installState.setupDoneAt && installSetupReady(installState.steps)) {
    resetUiAggReadRoad();
    const { adoptInstaller, markSetupDone } = await import('./install-setup');
    // The tab running setup still has the record to make: opened before it says done, every read here is refused.
    const waits = installState.following && !markerOf(devSystem)?.doneAt;

    // Whose the notes from before are is said once, in any tab and by any administrator: GET /me tells when it was.
    if (waits || installState.finish === 'whose') {
      await readMe(true);
      if (meNow.finish === 'whose') {
        markFinish('whose');

        return true;
      }
      if (waits) {
        if (installState.finish === 'whose') {
          await adoptInstaller().catch(() => undefined);
        }

        return true;
      }
    }
    if (installState.following) {
      await readMe(true);
      forgetSecretStore();
    } else {
      try {
        await markSetupDone();
      } catch (e: Json) {
        // Read again like any other failed row: the next pass finds the service ready and asks once more. Where an
        // earlier Workbench kept something, that row says it, unless the record is made (`adopted`) and only the end isn't.
        if (e?.adopted) {
          setInstallStep('devApi', 'failed', 'Running, but setup is not recorded as done yet. Trying again.', e.message);
        } else if (!keptRow()) {
          setInstallStep('devApi', 'failed', 'Running, but it could not make your record yet. Trying again.', e?.message || String(e));
        }

        return true;
      }
    }
    installState.setupDoneAt = Date.now();
    installState.setUp = true;
    installState.readyCard = true;
    releaseSetupHold();
    probeDevApiHealth().catch(() => undefined);
  }

  // While a setup this page started or follows is not done, a failed row is read again too: the cluster may recover by
  // itself (an image pull retried after the network came back), and the row turns Ready without a press (R13, PM 14).
  const settling = !!installState.setupStartedAt && !installState.setupDoneAt && installState.steps.some((s) => s.status === 'failed');

  return settling || installState.steps.some((s) => s.status === 'running') || Object.keys(installState.writing).length > 0;
}

/** Past VERIFY_FOR_MS the rows are still read while a setup is under way or anything downloads. */
function keepReading(): boolean {
  return (!!installState.setupStartedAt && !installState.setupDoneAt) || installState.steps.some((s) => !!s.downloading);
}

/**
 * Retry setup's first move for a row whose pods wait on an image (P2's pass 4): those pods are deleted, so their
 * Deployment makes new ones that pull now, rather than after the kubelet's back-off of up to five minutes.
 */
export async function kickWaitingPods(): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  for (const { step, namespace, name } of SERVICE_ROWS) {
    const row = installState.steps.find((s) => s.id === step);

    if (!(row?.status === 'failed' && /^pull-/.test(row.failure?.id || '')) && !installRowRetrying(row)) {
      continue;
    }
    const events = await readEvents(namespace);

    for (const pod of await readPods(namespace, name)) {
      const waiting = (pod?.status?.containerStatuses || []).some((c: Json) => /ImagePullBackOff|ErrImagePull/.test(c?.state?.waiting?.reason || ''));

      // A pod the kubelet is pulling for again still says ImagePullBackOff; deleting it would throw that try away.
      if (waiting && installPodPull(pod?.metadata?.name, events)?.kind !== 'pulling') {
        await devFetch(`${ LOCAL }/v1/pods/${ namespace }/${ pod.metadata.name }`, { method: 'DELETE' }).catch(() => undefined);
      }
    }
  }
}

let loop: ReturnType<typeof setTimeout> | null = null;
let loopUntil = 0;

/** Read the rows now, and again every ten seconds while anything is coming up, for up to fifteen minutes. */
export async function verifyInstall(): Promise<void> {
  loopUntil = Date.now() + VERIFY_FOR_MS;
  if (loop) {
    clearTimeout(loop);
    loop = null;
  }
  const again = async() => {
    loop = null;
    const moving = await readInstallReadiness().catch(() => true);

    if (moving && Date.now() < loopUntil) {
      loop = setTimeout(again, VERIFY_EVERY_MS);
    } else if (moving && keepReading()) {
      loop = setTimeout(again, VERIFY_SLOW_EVERY_MS);
    }
  };

  await again();
}

registerInstallVerify(verifyInstall);
