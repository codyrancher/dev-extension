/**
 * Setup on this cluster as the cluster records it (P2's R11, R12, R31, A5): the marker on the dev-system namespace
 * that says setup started, which tab is running it and when it finished; the Cluster check row (the two namespaces,
 * then a server-side dry run of the agent pod before any workload); and the read-only facts the consent card's
 * leftover check and the gate decide from.
 *
 * Page code that Chrome runs: browser functions are called bare.
 */
import {
  devFetch, clusterBase, DEV_SYSTEM_NAMESPACE, DEV_API, OUR_VERSION, readMe, forgetSecretStore, currentOwner,
} from './api';
import { CHANNEL } from './channel';
import { AGENT_NS } from './pod';
import { writeReleaseRecord } from './release-install';
import { RELEASE_TRACK_GOOD } from './release-track.mjs';
import { agentDeploymentBody } from './agent';
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { whenInstallNamesKnown } from './install-names';
import { installCreateFailure } from './install-messages.mjs';
import { markerOf, setupSituationOf, SETUP_MARKER } from './install-situation.mjs';
import { removalFoldersOf, removalStateOf } from './install-removal.mjs';
import {
  installState, setInstallStep, markFinish, markKept, keptRow, setupRunning, verifyInstallNow,
} from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const LOCAL = clusterBase('local');

/** How often the tab running setup says it is still at it (install-situation.mjs believes a beat for 45 s). */
const BEAT_MS = 15_000;

const SETUP_TAB_KEY = 'dev.setup-tab';

/** This tab, as the marker names the one running setup: the same after a reload, which carries its own setup on. */
export const SETUP_TAB = (() => {
  const made = `${ Date.now().toString(36) }-${ Math.random().toString(36).slice(2, 8) }`;

  try {
    const kept = sessionStorage.getItem(SETUP_TAB_KEY);

    if (!kept) {
      sessionStorage.setItem(SETUP_TAB_KEY, made);
    }

    return kept || made;
  } catch {
    return made;
  }
})();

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

/** The marker as this tab last wrote it, and the namespace's version then, for the one write a closing page can make. */
let written: { marker: Json; version: string } | null = null;

/** `over` is the namespace's version this write is for: one that has changed since, by another tab's `doneAt`, refuses it. */
async function sendMarker(marker: Json, { over = '', keepalive = false } = {}): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  const ns = await devFetch(`${ LOCAL }/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`, {
    method:    'PATCH',
    headers:   { 'Content-Type': 'application/merge-patch+json' },
    body:      JSON.stringify({ metadata: { ...(over ? { resourceVersion: over } : {}), annotations: { [SETUP_MARKER]: JSON.stringify(marker) } } }),
    timeoutMs: 8_000,
    keepalive,
  });

  written = { marker, version: String(ns?.metadata?.resourceVersion || '') };
}

let marking: Promise<void> = Promise.resolve();

/**
 * One change after another: a beat read before `doneAt` was written, and sent after it, would take it away. A beat is
 * also for the namespace as it was read (`beat`), since one given up on after its time can still arrive.
 */
function patchMarker(change: Record<string, unknown>, beat = false): Promise<void> {
  const next = marking.then(async() => {
    const ns = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`);

    if (ns) {
      await sendMarker({ ...(markerOf(ns) || {}), ...change }, { over: beat ? String(ns.metadata?.resourceVersion || '') : '' });
    }
  });

  marking = next.catch(() => undefined);

  return next;
}

let beating: ReturnType<typeof setInterval> | null = null;

/** Keep the marker's beat fresh while this tab runs setup, so another tab follows instead of starting a second install. */
export function startSetupBeat(): void {
  if (beating || CHANNEL === 'live') {
    return;
  }
  const beat = () => {
    patchMarker({ beat: Date.now(), tab: SETUP_TAB }, true).catch(() => undefined);
  };
  // A closed tab gives setup up as it goes, so the next one carries it on at once instead of waiting out the beat.
  const giveUp = () => {
    if (written?.version && !written.marker.doneAt) {
      sendMarker({ ...written.marker, beat: 1 }, { over: written.version, keepalive: true }).catch(() => undefined);
    }
  };

  window.addEventListener('pagehide', giveUp);
  // One carried on from another tab is claimed at once; a new one's marker is made with its namespace (runClusterCheck).
  if (installState.interrupted) {
    beat();
  }
  beating = setInterval(() => {
    if (installState.setupDoneAt) {
      clearInterval(beating as ReturnType<typeof setInterval>);
      beating = null;
      window.removeEventListener('pagehide', giveUp);

      return;
    }
    beat();
  }, BEAT_MS);
}

/** Whether no setup is under way here, as the marker says it now: false too when that could not be read. */
export async function setupEnded(): Promise<boolean> {
  const ns = await readOne(`/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }`).catch(() => null);
  const marker = markerOf(ns);

  return !!ns && (!marker || !!marker.doneAt);
}

/** dev-api's answers that end a setup without a record: the caller is no Rancher user, or it has no such route (an older one). */
const ADOPT_ANSWERS = [400, 404, 405];

/** No answer, or dev-api not there for a moment: asked again, where any other refusal waits for Retry setup. */
const ADOPT_AGAIN = [0, 502, 503, 504];

/**
 * Make the record without which dev-api's person routes answer everybody 409: whoever set Workbench up here before, else
 * the installing administrator. `mine` is their answer to whose the notes and conversations here are, when they were
 * asked. Throws when there is none yet: a setup called done without it was one nobody could open. The row says why (V64).
 */
export async function adoptInstaller(mine?: boolean): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  const asked = installState.finish === 'whose';
  let answer: Json = null;

  if (keptRow()?.status === 'pending' || (keptRow()?.status === 'failed' && installState.retrying)) {
    markKept('running');
  }
  for (let attempt = 1; ; attempt++) {
    try {
      answer = await devFetch(`${ DEV_API }/system/adopt`, {
        method: 'POST', timeoutMs: 15_000, ...(mine === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mine }) }),
      });
      break;
    } catch (e: Json) {
      const status = Number(e?.status) || 0;

      if (ADOPT_ANSWERS.includes(status)) {
        break;
      }
      if (status === 409 && e.finish === 'whose') {
        markFinish('whose');
        markKept('pending');
        throw e;
      }
      if (status === 409 || attempt === 3) {
        if (status === 409 || (keptRow() && !ADOPT_AGAIN.includes(status))) {
          markKept('failed', e?.message || String(e));
        }
        throw e;
      }
      await sleep(1_000);
    }
  }
  // Their record and store exist from now on. This page asked before there were any, and would go on as if there were none.
  await readMe(true);
  forgetSecretStore();
  await keptEnded(answer, mine, asked);
}

/** What became of the notes and conversations an earlier Workbench kept, from dev-api's answer: said on the last card. */
async function keptEnded(answer: Json, mine: boolean | undefined, asked: boolean): Promise<void> {
  const me = await currentOwner();
  const theirs = !!me && !!answer?.owner && answer.owner !== me;
  const made = !!answer?.wrote?.length;
  let how: typeof installState.kept.how = '';

  if (theirs) {
    how = asked ? 'said' : (made ? 'theirs' : '');
  } else if (mine === false) {
    how = 'left';
  } else if (made && keptRow()) {
    how = 'back';
  }
  if (how) {
    installState.kept = { how, name: answer?.name === answer?.userId ? '' : String(answer?.name || '') };
  }
  if (keptRow()) {
    markKept('ready');
  }
  markFinish('');
  // Workbench was set up before this page: its last card is where they are told whose the question turned out to be.
  installState.readyCard ||= how === 'said' && !setupRunning();
}

/**
 * The administrator's answer to whose the kept notes and conversations are. A tab that followed another's setup ends it.
 * False when it did not get through: nothing sends it again, so the question waits for another press. A refusal is the row's.
 */
export async function answerKept(mine: boolean): Promise<boolean> {
  const answered = await adoptInstaller(mine).then(() => true, () => false);

  if (answered && setupRunning()) {
    installState.following = false;
    await verifyInstallNow();
  }
  const lost = !answered && installState.finish === 'whose' && keptRow()?.status === 'running';

  if (lost) {
    markKept('pending');
  }

  return !lost;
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
    await adoptInstaller();
    const plugin = await devFetch(PLUGIN_PATH, { timeoutMs: 8_000 }).catch(() => null);
    const done = { pluginUid: plugin?.metadata?.uid || '', version: OUR_VERSION };
    // dev-api writes the marker, since a cluster can refuse the person who set Workbench up (V70). Asked apart from the
    // record, so that a failure says which of the two it was, and the last card still knows what became of the notes.
    const answer = await devFetch(`${ DEV_API }/system/adopt`, {
      method: 'POST', timeoutMs: 15_000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done }),
    }).catch((e: Json) => {
      if (ADOPT_ANSWERS.includes(Number(e?.status))) {
        return null;
      }
      throw Object.assign(e, { adopted: true });
    });

    // An older dev-api records nothing, and says so by leaving `doneAt` out.
    if (!answer?.doneAt) {
      await patchMarker({ doneAt: Date.now(), ...done }).catch(() => undefined);
    }
    // The version the first update came from, for one made on Rancher's Extensions page (release-updates.ts
    // adoptOutsideUpdate). Created only: a record that is here already says more.
    await writeReleaseRecord(null, { [RELEASE_TRACK_GOOD]: OUR_VERSION }).catch(() => undefined);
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

/** A namespace, created if it is not there (then it is answered); the marker goes on dev-system when this tab makes it. */
async function ensureNamespace(name: string, marker: Json): Promise<Json> {
  if (CHANNEL === 'live') {
    return null;
  }
  const existing = await readOne(`/v1/namespaces/${ name }`);

  if (existing) {
    return null;
  }
  const annotations = marker ? { [SETUP_MARKER]: JSON.stringify(marker) } : undefined;

  return devFetch(`${ LOCAL }/v1/namespaces`, {
    method: 'POST',
    body:   JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, ...(annotations ? { annotations } : {}) } }),
  }).catch((e: Json) => {
    if (Number(e?.status) !== 409) {
      throw e;
    }

    return null;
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

    const made = await ensureNamespace(DEV_SYSTEM_NAMESPACE, marker);

    if (made) {
      written = { marker, version: String(made.metadata?.resourceVersion || '') };
    }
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
