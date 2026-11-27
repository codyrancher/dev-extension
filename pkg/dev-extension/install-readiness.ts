// The install rows, read back from the cluster after an admin's install pass (install-onboarding F7,
// AC 7 and 9): a row is ready when its Deployment is Available, the aggregator's APIService too, and
// the Apps Plus CRDs are Established. Until then it is running, with the pod's own reason when one
// stands out; past twice its typical time it is stuck (install-phase.mjs); a reason that waiting will
// not clear (ImagePullBackOff, CrashLoopBackOff) is failed at once.
//
// Admins only: it reads Deployments, pods, an APIService and CRDs, which nobody else may. Everybody
// else reads the same facts from dev-api's GET /system/health (status.ts).
import { devFetch, clusterBase, DEV_SYSTEM_NAMESPACE } from './api';
import { AGENT_NS, AGENT_OBJECT } from './pod';
import { serviceReadinessOf, serviceReadinessApiService } from './service-readiness.mjs';
import {
  installState, setInstallStep, markInstallWritten, registerInstallVerify,
} from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const LOCAL = clusterBase('local');

/** The aggregator's APIService, whose Available condition decides whether the aggregator row is ready. */
const UI_AGG_APISERVICE_NAME = 'v1alpha1.ui.dev-extension.ourhome.dev';

/** The Deployment behind each row, and its pods' `app` label. */
const SERVICE_ROWS: { step: string; namespace: string; name: string }[] = [
  { step: 'extApi', namespace: DEV_SYSTEM_NAMESPACE, name: 'external-services-api' },
  { step: 'devApi', namespace: DEV_SYSTEM_NAMESPACE, name: 'dev-api' },
  { step: 'uiAgg', namespace: DEV_SYSTEM_NAMESPACE, name: 'ui-aggregator-api' },
  { step: 'agent', namespace: AGENT_NS, name: AGENT_OBJECT },
];

const APPS_PLUS_CRD_NAMES = ['apps.appsplus.io', 'appinstances.appsplus.io'];

/** How often the rows are read again while any is still coming up, and for how long at most. */
const VERIFY_EVERY_MS = 10_000;
const VERIFY_FOR_MS = 15 * 60_000;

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

  return list?.data || [];
}

/** A row's state from one Deployment's readiness, keeping it running while its own install step still runs. */
function settleService(stepId: string, name: string, read: { state: string; reason: string; rolling?: boolean }): void {
  const row = installState.steps.find((s) => s.id === stepId);

  if (!row) {
    return;
  }
  if (read.state === 'ready') {
    if (!read.rolling) {
      markInstallWritten(name);
    }
    setInstallStep(stepId, 'ready', read.rolling ? 'Running; moving onto the new release…' : 'Running', read.reason);
  } else if (read.state === 'down') {
    setInstallStep(stepId, 'failed', `Not running: ${ read.reason }`, read.reason);
  } else if (read.state === 'missing' && row.status !== 'running') {
    setInstallStep(stepId, 'failed', `Not created. ${ installState.problems[`apps.deployments/${ name }`] || 'Retry setup to create it.' }`, 'not created');
  } else {
    setInstallStep(stepId, 'running', read.reason ? `Waiting: ${ read.reason }` : 'Waiting for it to run…', read.reason);
  }
}

/** Read every row once and set each from what the cluster says. Returns whether anything is still coming up. */
export async function readInstallReadiness(): Promise<boolean> {
  const namespace = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`);

  if (namespace) {
    setInstallStep('rbac', 'ready', 'dev-system exists');
  } else if (namespace === null) {
    setInstallStep('rbac', 'failed', `dev-system was not created. ${ installState.problems[`namespaces/${ DEV_SYSTEM_NAMESPACE }`] || '' }`.trim(), 'not created');
  }

  await Promise.all(SERVICE_ROWS.map(async({ step, namespace: ns, name }) => {
    const [deployment, pods] = await Promise.all([readOne(`/v1/apps.deployments/${ ns }/${ name }`), readPods(ns, name)]);

    if (deployment === undefined) {
      return;
    }
    let read = serviceReadinessOf(deployment, pods);

    // The aggregator is only of use once the apiserver routes to it.
    if (step === 'uiAgg' && read.state === 'ready') {
      const apiService = await readOne(`/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE_NAME }`);
      const api = apiService === undefined ? null : serviceReadinessApiService(apiService);

      if (api && api.state !== 'ready') {
        read = { state: api.state === 'down' ? 'down' : 'starting', reason: `APIService: ${ api.reason }`, rolling: false };
      }
    }
    settleService(step, name, read);
  }));

  const crds = await Promise.all(APPS_PLUS_CRD_NAMES.map((name) => readOne(`/v1/apiextensions.k8s.io.customresourcedefinitions/${ name }`)));

  if (crds.every((crd) => crd !== undefined)) {
    const established = crds.every((crd) => crd && (crd.status?.conditions || []).some((c: Json) => c.type === 'Established' && c.status === 'True'));

    setInstallStep('apps', established ? 'ready' : 'failed', established ? 'Registered' : 'The Apps Plus CRDs are not registered, so no workspace template can be installed. Retry setup.', established ? '' : 'CRDs missing');
  }

  return installState.steps.some((s) => s.status === 'running') || Object.keys(installState.writing).length > 0;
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
    }
  };

  await again();
}

registerInstallVerify(verifyInstall);
