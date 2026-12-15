/**
 * Setup on this cluster as the cluster records it (P2's R11, R12, R31, A5): the marker on the dev-system namespace
 * that says setup started, which tab is running it and when it finished; the Cluster check row (the two namespaces,
 * then a server-side dry run of the agent pod before any workload); and the read-only facts the consent card's
 * leftover check and the gate decide from.
 *
 * Page code that Chrome runs: browser functions are called bare.
 */
import {
  devFetch, clusterBase, DEV_SYSTEM_NAMESPACE, DEV_API, OUR_VERSION,
} from './api';
import { CHANNEL } from './channel';
import { AGENT_NS } from './pod';
import { agentDeploymentBody } from './agent';
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { whenInstallNamesKnown } from './install-names';
import { installCreateFailure } from './install-messages.mjs';
import { markerOf, setupSituationOf, SETUP_MARKER } from './install-situation.mjs';
import { removalFoldersOf, removalStateOf } from './install-removal.mjs';
import { installState, setInstallStep } from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const LOCAL = clusterBase('local');

/** How often the tab running setup says it is still at it (install-situation.mjs believes a beat for 45 s). */
const BEAT_MS = 15_000;

/** This page load, as the marker names the tab running setup. */
export const SETUP_TAB = `${ Date.now().toString(36) }-${ Math.random().toString(36).slice(2, 8) }`;

/** The UIPlugin Rancher made for this extension: its uid tells a reinstall from an upgrade (R31). */
export const PLUGIN_PATH = `${ LOCAL }/v1/catalog.cattle.io.uiplugins/cattle-ui-plugin-system/dev-extension`;

async function readOne(path: string): Promise<Json> {
  try {
    return await devFetch(`${ LOCAL }${ path }`, { timeoutMs: 8_000 });
  } catch (e: Json) {
    if (Number(e?.status) === 404) {
      return null;
    }
    throw e;
  }
}

async function patchMarker(change: Record<string, unknown>): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  const ns = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`);

  if (!ns) {
    return;
  }
  const marker = { ...(markerOf(ns) || {}), ...change };

  await devFetch(`${ LOCAL }/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ metadata: { annotations: { [SETUP_MARKER]: JSON.stringify(marker) } } }),
  });
}

let beating: ReturnType<typeof setInterval> | null = null;

/** Keep the marker's beat fresh while this tab runs setup, so another tab follows instead of starting a second install. */
export function startSetupBeat(): void {
  if (beating || CHANNEL === 'live') {
    return;
  }
  beating = setInterval(() => {
    if (installState.setupDoneAt) {
      clearInterval(beating as ReturnType<typeof setInterval>);
      beating = null;

      return;
    }
    patchMarker({ beat: Date.now(), tab: SETUP_TAB }).catch(() => undefined);
  }, BEAT_MS);
}

let markingDone: Promise<void> | null = null;

/** Rows 1 to 7 are ready: adopt the installing admin on a fresh cluster, then record doneAt on the marker (R31). */
export async function markSetupDone(): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  if (markingDone) {
    return markingDone;
  }
  markingDone = (async() => {
    // Adopt the installing administrator on a brand-new cluster so dev-api's person routes open immediately (no 409 lock).
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await devFetch(`${ DEV_API }/system/adopt`, { method: 'POST', timeoutMs: 15_000 });
        break;
      } catch (e: Json) {
        const status = Number(e?.status);

        if (status === 409 || status === 400 || status === 403 || attempt === 2) {
          break;
        }
        await sleep(1_000);
      }
    }
    const plugin = await devFetch(PLUGIN_PATH, { timeoutMs: 8_000 }).catch(() => null);

    await patchMarker({ doneAt: Date.now(), pluginUid: plugin?.metadata?.uid || '', version: OUR_VERSION }).catch(() => undefined);
    // The folders an earlier removal kept are in use again: the next consent card should not offer them back (R34).
    const nodes = await readOne('/v1/nodes').catch(() => null);

    for (const node of nodes?.data || []) {
      if (removalFoldersOf(node)) {
        await devFetch(`${ LOCAL }/v1/nodes/${ node.metadata.name }`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body:    JSON.stringify({ metadata: { annotations: { 'dev.rancher.io/folders-kept': null } } }),
        }).catch(() => undefined);
      }
    }
  })().finally(() => {
    markingDone = null;
  });

  return markingDone;
}

/** "Use what's here": the services stay, and the marker takes this UIPlugin as its own (R31). */
export async function adoptHere(): Promise<void> {
  const plugin = await devFetch(PLUGIN_PATH, { timeoutMs: 8_000 }).catch(() => null);
  const ns = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`).catch(() => null);

  if (ns) {
    await patchMarker({
      startedAt: markerOf(ns)?.startedAt || Date.now(), pluginUid: plugin?.metadata?.uid || '', adoptedAt: Date.now(),
    }).catch(() => undefined);
  }
}

/**
 * What the gate decides from, read only: the namespaces and their marker, the services, the APIService, the
 * UIPlugin (and a removal recorded on it, A2), and the node's kept-folders record. Nothing here writes.
 */
export async function readSetupFacts(): Promise<Json> {
  // The names first: which APIService and node folder are this cluster's (install-names.ts). No answer is doubt.
  if (!(await whenInstallNamesKnown())) {
    throw new Error('Could not ask the cluster which API group Workbench uses here.');
  }
  const [devSystem, devAgents, devApi, apiService, plugin, nodes, deployments] = await Promise.all([
    readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`),
    readOne(`/v1/namespaces/${ AGENT_NS }`),
    readOne(`/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }/dev-api`),
    readOne(`/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`),
    devFetch(PLUGIN_PATH, { timeoutMs: 8_000 }).catch(() => null),
    readOne('/v1/nodes').catch(() => null),
    readOne(`/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }`).catch(() => null),
  ]);
  const marker = markerOf(devSystem);
  const node = nodes?.data?.[0] || null;
  const services = (deployments?.data || []).length + (devAgents ? 1 : 0);
  const workspaces = devApi ? ((await readOne('/v1/appsplus.io.appinstances').catch(() => null))?.data || []).filter((i: Json) => !!i?.metadata?.labels?.['dev.rancher.io/workspace']).length : 0;

  return {
    devSystem, devAgents, devApi, apiService, plugin, marker, node, services, workspaces,
    removal:     removalStateOf(plugin),
    keptFolders: removalFoldersOf(node),
  };
}

/** What the facts mean for this page (install-situation.mjs's rule, with this tab and this release). */
export function setupSituation(facts: Json, now = Date.now()): { kind: string; leftover: Json } {
  return setupSituationOf(facts, { now, tab: SETUP_TAB, ours: OUR_VERSION, apiService: UI_AGG_APISERVICE });
}

/** A namespace, created if it is not there; the marker goes on dev-system when this tab is the one to make it. */
async function ensureNamespace(name: string, marker: Json): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  const existing = await readOne(`/v1/namespaces/${ name }`);

  if (existing) {
    return;
  }
  const annotations = marker ? { [SETUP_MARKER]: JSON.stringify(marker) } : undefined;

  await devFetch(`${ LOCAL }/v1/namespaces`, {
    method: 'POST',
    body:   JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, ...(annotations ? { annotations } : {}) } }),
  }).catch((e: Json) => {
    if (Number(e?.status) !== 409) {
      throw e;
    }
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Row 1, Cluster check (R11): the two namespaces, then a server-side dry run of the agent pod (nothing is kept),
 * before any workload is created. A cluster that already runs the agent pod admitted it once and is not asked again,
 * so a set-up cluster's page loads do not pay for the check. Resolves whether setup may go on.
 */
export async function runClusterCheck(): Promise<boolean> {
  if (CHANNEL === 'live') {
    return true;
  }
  setInstallStep('cluster', 'running');
  try {
    const now = Date.now();

    const marker = {
      startedAt: installState.setupStartedAt || now, beat: now, tab: SETUP_TAB, version: OUR_VERSION,
    };

    await ensureNamespace(DEV_SYSTEM_NAMESPACE, marker);
    await ensureNamespace(AGENT_NS, null);
    // A consented setup on a cluster whose dev-system was already there (made by hand, or an install that stopped
    // before its marker existed) takes the marker now, so a reload resumes it rather than asking again.
    if (installState.setupStartedAt && !installState.setupDoneAt) {
      const ns = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`);

      if (ns && !markerOf(ns)?.startedAt) {
        await patchMarker(marker);
      }
    }
  } catch (e: Json) {
    const failure = installCreateFailure(e, { kind: 'Namespace', name: DEV_SYSTEM_NAMESPACE });

    setInstallStep('cluster', 'failed', failure.what, failure.quote);
    rowFailure('cluster', failure);

    return false;
  }
  if (await readOne(`/v1/apps.deployments/${ AGENT_NS }/agent`).catch(() => null)) {
    setInstallStep('cluster', 'ready', 'The cluster runs the agent pod already.');

    return true;
  }
  // A new namespace's default ServiceAccount arrives a moment after it, and admission refuses a pod without one.
  for (let n = 0; n < 20 && !(await readOne(`/v1/serviceaccounts/${ AGENT_NS }/default`).catch(() => null)); n++) {
    await sleep(500);
  }
  const template = (agentDeploymentBody() as Json).spec.template;
  const { serviceAccountName: _account, ...spec } = template.spec;

  try {
    await devFetch(`${ LOCAL }/api/v1/namespaces/${ AGENT_NS }/pods?dryRun=All`, {
      method: 'POST',
      body:   JSON.stringify({
        apiVersion: 'v1', kind: 'Pod', metadata: { name: 'agent-admission-check', namespace: AGENT_NS, labels: template.metadata?.labels }, spec,
      }),
    });
  } catch (e: Json) {
    const failure = installCreateFailure({ status: e?.status, message: e?.message || String(e) }, { kind: 'Pod', name: 'agent' });

    setInstallStep('cluster', 'failed', failure.what, failure.quote);
    rowFailure('cluster', failure);

    return false;
  }
  setInstallStep('cluster', 'ready', 'Namespaces made, and the cluster admits the agent pod.');

  return true;
}

/** Put a row's failure in a person's words on the row (install-messages.mjs). */
export function rowFailure(id: string, failure: Json): void {
  const row = installState.steps.find((s) => s.id === id);

  if (row) {
    row.failure = failure;
  }
}
