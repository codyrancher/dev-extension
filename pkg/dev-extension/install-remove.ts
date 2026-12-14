/**
 * Removing Dev from this Rancher (P2's R25 to R29, A2), run by the administrator's page as setup is: the review
 * sheet's counts (read only), then the rows in the order install-removal.mjs gives, each read back from the cluster,
 * with the removal's state kept on the extension's own UIPlugin so a reload mid-removal resumes it after dev-system is
 * gone. Every step is safe to run again: a thing already gone is done.
 *
 * Page code that Chrome runs: browser functions are called bare.
 */
import { reactive } from 'vue';
import {
  devFetch, clusterBase, DEV_SYSTEM_NAMESPACE, K8S_METADATA_ONLY,
} from './api';
import { AGENT_NS, AGENT_CREDENTIAL_POLICY } from './pod';
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { installCreates, installAccessObjects, INSTALL_APPS } from './install-objects.mjs';
import { WORKBENCH_DEFAULTS_EDITOR, WORKBENCH_USER } from './ui-aggregator-install.mjs';
import {
  REMOVAL_ANNOTATION, FOLDERS_KEPT_ANNOTATION, removalRows, removalKeepTypes, removalTokenIsDev, removalStays, removalDoneWords,
  removalStateOf, removalCleanupScript, removalFoldersRecord,
} from './install-removal.mjs';
import { installQuote } from './install-messages.mjs';
import { PLUGIN_PATH } from './install-setup';
import { registerRemovalResume } from './install-gate';
import { findChartRepo } from './release-repo';
import { readDrawerState, writeDrawerState } from './drawer';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const LOCAL = clusterBase('local');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const removalState = reactive<{
  active: boolean; done: boolean; startedAt: number; finishedAt: number; retrying: boolean;
  rows: Json[]; choices: Json; facts: Json; stays: string[];
}>({
  active: false, done: false, startedAt: 0, finishedAt: 0, retrying: false, rows: [], choices: {}, facts: {}, stays: [],
});

async function get(path: string, accept?: string): Promise<Json> {
  try {
    return await devFetch(`${ LOCAL }${ path }`, { timeoutMs: 10_000, ...(accept ? { headers: { Accept: accept } } : {}) });
  } catch (e: Json) {
    if (Number(e?.status) === 404) {
      return null;
    }
    throw e;
  }
}

async function del(path: string): Promise<void> {
  try {
    await devFetch(`${ LOCAL }${ path }`, { method: 'DELETE', timeoutMs: 15_000 });
  } catch (e: Json) {
    if (Number(e?.status) !== 404) {
      throw e;
    }
  }
}

const list = async(path: string, accept?: string): Promise<Json[]> => (await get(path, accept).catch(() => null))?.items || [];

/** Dev's Rancher instances in a cloud: AppInstances of the rancher apps (only those Dev made, R26 via A5's sign-off). */
function cloudRanchersOf(instances: Json[]): Json[] {
  return instances.filter((i) => ['rancher-single', 'rancher-ha'].includes(i?.spec?.app || i?.metadata?.labels?.['dev.rancher.io/app']))
    .map((i) => ({
      name: i.metadata.name, type: i.spec?.values?.instanceType || i.spec?.values?.size || '', region: i.spec?.values?.region || '', raw: i,
    }));
}

/**
 * What the review sheet lists, read from the cluster when it opens (R25). Nothing is written. The counts are of what
 * exists: a group with nothing in it is not listed.
 */
export async function readRemovalFacts(): Promise<Json> {
  const [instances, apps, secrets, tokens, repo, devDeployments, agentDeployments, configMaps, clusterRoles, clusterBindings, apiService, types] = await Promise.all([
    list('/apis/appsplus.io/v1alpha1/appinstances'),
    list('/apis/appsplus.io/v1alpha1/apps'),
    // The stores are only counted, by name: their metadata, never their data (multi-user P1.13).
    list(`/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/secrets`, K8S_METADATA_ONLY),
    devFetch('/v3/tokens?limit=-1', { timeoutMs: 10_000 }).then((r: Json) => r?.data || []).catch(() => []),
    findChartRepo().catch(() => ''),
    list(`/apis/apps/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/deployments`),
    list(`/apis/apps/v1/namespaces/${ AGENT_NS }/deployments`),
    list(`/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/configmaps`),
    list('/apis/rbac.authorization.k8s.io/v1/clusterroles'),
    list('/apis/rbac.authorization.k8s.io/v1/clusterrolebindings'),
    get(`/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`).catch(() => undefined),
    get('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/apps.appsplus.io').catch(() => undefined),
  ]);
  const namespacesFound = (await Promise.all([AGENT_NS, DEV_SYSTEM_NAMESPACE].map(async(ns) => ((await get(`/api/v1/namespaces/${ ns }`).catch(() => undefined)) === null ? '' : ns))))
    .filter(Boolean);
  const clouds = cloudRanchersOf(instances);
  const others = instances.filter((i) => !clouds.some((c) => c.name === i.metadata.name));
  const appOf = (i: Json) => i?.spec?.app || i?.metadata?.labels?.['dev.rancher.io/app'] || '';
  const previews = others.filter((i) => appOf(i) === 'dashboard-preview').length;
  const shares = others.filter((i) => appOf(i) === 'rancher-share').length;
  const workspaces = others.length - previews - shares;
  const created = [...installCreates().flatMap((i) => i.objects), ...installAccessObjects()];
  // The roles that exist of those setup creates; what could not be read counts as there.
  const existing = new Set([...clusterRoles.map((r: Json) => `ClusterRole ${ r.metadata?.name }`), ...clusterBindings.map((r: Json) => `ClusterRoleBinding ${ r.metadata?.name }`)]);
  const roles = created.filter((o) => (o.kind === 'ClusterRole' || o.kind === 'ClusterRoleBinding') && (!existing.size || existing.has(`${ o.kind } ${ o.name }`))).length;
  const keep = removalKeepTypes({ apps, instances, devApps: INSTALL_APPS } as Json);

  return {
    workspaces,
    previews,
    shares,
    clouds:      clouds.map(({ raw: _raw, ...c }) => c),
    people:      secrets.filter((s: Json) => /^dev-secrets-/.test(s.metadata?.name || '')).length,
    roles,
    services:    [...devDeployments, ...agentDeployments].map((d: Json) => d.metadata?.name),
    settings:    configMaps.filter((c: Json) => /^dev-(settings|my-work|prefs-)/.test(c.metadata?.name || '')).length,
    apiService:  apiService !== null,
    types:       types !== null,
    tokens:      tokens.filter(removalTokenIsDev).length,
    keepTypes:   keep.keep,
    repo,
    instances:   instances.map((i: Json) => i.metadata.name),
    unpushed:    [],
    namespaces:  [AGENT_NS, DEV_SYSTEM_NAMESPACE],
    namespacesFound,
    folderBytes: 0,
  };
}

/** The removal's record on the UIPlugin, written as it goes (A2). */
async function record(): Promise<void> {
  const state = {
    startedAt: removalState.startedAt,
    choices:   removalState.choices,
    facts:     removalState.facts,
    rows:      Object.fromEntries(removalState.rows.map((r: Json) => [r.id, { status: r.status, tookMs: r.tookMs || 0, words: r.words || '' }])),
  };

  await devFetch(PLUGIN_PATH, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ metadata: { annotations: { [REMOVAL_ANNOTATION]: JSON.stringify(state) } } }),
  }).catch(() => undefined);
}

async function clearRecord(): Promise<void> {
  await devFetch(PLUGIN_PATH, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ metadata: { annotations: { [REMOVAL_ANNOTATION]: null } } }),
  }).catch(() => undefined);
}

/** Wait until `gone()` says so, or `ms` pass: true when it went. */
async function until(gone: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    if (await gone().catch(() => false)) {
      return true;
    }
    await sleep(3_000);
  }

  return gone().catch(() => false);
}

class Stall extends Error {
  failure: Json;

  constructor(failure: Json) {
    super(failure.what);
    this.failure = failure;
  }
}

/** What holds a Terminating namespace, from its conditions, in a few words: "held by Pod dev-system/x". */
async function holderOf(ns: string): Promise<string> {
  const n = await get(`/api/v1/namespaces/${ ns }`).catch(() => null);
  const conditions = (n?.status?.conditions || []).filter((c: Json) => c.status === 'True');

  return conditions.map((c: Json) => c.message).filter(Boolean).join(' ').slice(0, 300);
}

const ROLE_KINDS: Record<string, string> = {
  ClusterRole:                      '/apis/rbac.authorization.k8s.io/v1/clusterroles',
  ClusterRoleBinding:               '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings',
  RoleTemplate:                     '/apis/management.cattle.io/v3/roletemplates',
  ValidatingAdmissionPolicy:        '/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicies',
  ValidatingAdmissionPolicyBinding: '/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicybindings',
};

/** Remove Workbench's ValidatingAdmissionPolicyBindings and Policies before deleting namespaces so nothing blocks termination. */
async function removeAdmissionPolicies(): Promise<void> {
  const names = new Set<string>([AGENT_CREDENTIAL_POLICY]);

  for (const o of installAccessObjects()) {
    if (o.kind === 'ValidatingAdmissionPolicy' || o.kind === 'ValidatingAdmissionPolicyBinding') {
      names.add(o.name);
    }
  }
  for (const name of names) {
    await del(`${ ROLE_KINDS.ValidatingAdmissionPolicyBinding }/${ name }`);
  }
  for (const name of names) {
    await del(`${ ROLE_KINDS.ValidatingAdmissionPolicy }/${ name }`);
  }
}

/** Each row's work. Throws a Stall with a person's words when it cannot finish. */
const STEPS: Record<string, () => Promise<string>> = {
  async clouds() {
    if (removalState.choices.cloudsChoice !== 'delete') {
      return '';
    }
    for (const c of removalState.facts.clouds || []) {
      await del(`/apis/appsplus.io/v1alpha1/appinstances/${ c.name }`);
    }
    const went = await until(async() => (await list('/apis/appsplus.io/v1alpha1/appinstances')).every((i: Json) => !(removalState.facts.clouds || []).some((c: Json) => c.name === i.metadata.name)), 10 * 60_000);

    if (!went) {
      const name = (removalState.facts.clouds || [])[0]?.name || 'a Rancher';

      throw new Stall({
        id: 'cloud', what: `AWS did not delete ${ name }.`, quote: '', fix: 'Delete it in the AWS console, then press Retry removal.',
      });
    }

    return '';
  },

  async workspaces() {
    const instances = await list('/apis/appsplus.io/v1alpha1/appinstances');

    for (const i of instances) {
      await del(`/apis/appsplus.io/v1alpha1/appinstances/${ i.metadata.name }`);
    }
    // The Kubernetes API honors labelSelector; the label is checked here too, so a list that did not select deletes no
    // namespace of anybody else's.
    for (const ns of await list('/api/v1/namespaces?labelSelector=dev.rancher.io%2Fworkspace')) {
      if (ns.metadata?.labels?.['dev.rancher.io/workspace'] !== undefined) {
        await del(`/api/v1/namespaces/${ ns.metadata.name }`);
      }
    }
    await until(async() => (await list('/apis/appsplus.io/v1alpha1/appinstances')).length === 0, 3 * 60_000);

    return '';
  },

  async templates() {
    for (const name of INSTALL_APPS) {
      await del(`/apis/appsplus.io/v1alpha1/apps/${ name }`);
    }

    return '';
  },

  async apiservice() {
    await del(`/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`);
    if (!await until(async() => !(await get(`/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`)), 60_000)) {
      throw new Stall({
        id: 'apiservice', what: 'Rancher did not delete the API registration.', quote: '', fix: 'Press Retry removal. Namespaces cannot finish deleting while it is here.',
      });
    }

    return '';
  },

  async namespaces() {
    // Delete admission policies/bindings first so an older or active VAP can never deadlock namespace deletion.
    await removeAdmissionPolicies();
    // Include per-person namespaces (dev-u-*) labeled by Workbench; double-check both label and prefix so no other
    // namespace on the cluster is ever touched.
    const personNamespaces = (await list('/api/v1/namespaces?labelSelector=dev.rancher.io%2Fkind%3Dperson'))
      .filter((ns: Json) => ns.metadata?.labels?.['dev.rancher.io/kind'] === 'person' && /^dev-u-/.test(ns.metadata?.name || ''))
      .map((ns: Json) => String(ns.metadata.name));
    const allNamespaces = [AGENT_NS, DEV_SYSTEM_NAMESPACE, ...personNamespaces];

    for (const ns of allNamespaces) {
      await del(`/api/v1/namespaces/${ ns }`);
    }
    const went = await until(async() => {
      const remaining = await Promise.all(allNamespaces.map((ns) => get(`/api/v1/namespaces/${ ns }`)));

      return remaining.every((n) => !n);
    }, 4 * 60_000);

    if (!went) {
      throw new Stall({
        id:    'namespace-held',
        what:  'The dev-system namespace is still deleting.',
        quote: await holderOf(DEV_SYSTEM_NAMESPACE) || await holderOf(AGENT_NS),
        fix:   'It may still finish. Open namespace/dev-system to see what holds it, or press Retry removal.',
      });
    }

    return '';
  },

  async roles() {
    const objects = [...installCreates().flatMap((i) => i.objects), ...installAccessObjects()];

    for (const o of objects) {
      if (ROLE_KINDS[o.kind]) {
        await del(`${ ROLE_KINDS[o.kind] }/${ o.name }`);
      } else if ((o.kind === 'Role' || o.kind === 'RoleBinding') && !['dev-system', 'dev-agents'].includes(o.namespace)) {
        await del(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ o.namespace }/${ o.kind === 'Role' ? 'roles' : 'rolebindings' }/${ o.name }`);
      }
    }
    // Remove workbench-defaults-editor ClusterRole, dev-agent-credential-writer VAP/binding, and any per-user/group
    // workbench-user ClusterRoleBindings.
    await removeAdmissionPolicies();
    await del(`${ ROLE_KINDS.ClusterRole }/${ WORKBENCH_DEFAULTS_EDITOR }`);
    for (const crb of await list(ROLE_KINDS.ClusterRoleBinding)) {
      const name = String(crb.metadata?.name || '');

      if (crb.roleRef?.name === WORKBENCH_USER && /^workbench-user-[ug]-/.test(name)) {
        await del(`${ ROLE_KINDS.ClusterRoleBinding }/${ name }`);
      }
    }

    return '';
  },

  async types() {
    const keep = removalKeepTypes({
      apps: await list('/apis/appsplus.io/v1alpha1/apps'), instances: await list('/apis/appsplus.io/v1alpha1/appinstances'), devApps: INSTALL_APPS,
    } as Json);

    removalState.facts.keepTypes = keep.keep;
    if (!keep.keep) {
      await del('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/appinstances.appsplus.io');
      await del('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/apps.appsplus.io');
    }

    return '';
  },

  async folders() {
    const nodes = await list('/api/v1/nodes');
    const node = nodes[0]?.metadata?.name;

    if (removalState.choices.keepFolders) {
      if (node) {
        await devFetch(`${ LOCAL }/api/v1/nodes/${ node }`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body:    JSON.stringify({ metadata: { annotations: { [FOLDERS_KEPT_ANNOTATION]: removalFoldersRecord({ conversations: removalState.facts.conversations || 0, bytes: 0, at: new Date().toISOString() }) } } }),
        }).catch(() => undefined);
      }

      return '';
    }
    const name = 'dev-remove-folders';
    const path = `/api/v1/namespaces/default/pods/${ name }`;

    await del(path);
    await until(async() => !(await get(path)), 30_000);
    try {
      await devFetch(`${ LOCAL }/api/v1/namespaces/default/pods`, {
        method: 'POST',
        body:   JSON.stringify({
          apiVersion: 'v1',
          kind:       'Pod',
          metadata:   { name, namespace: 'default', labels: { app: name } },
          spec:       {
            restartPolicy: 'Never',
            ...(node ? { nodeName: node } : {}),
            containers:    [{
              name: 'remove', image: 'alpine:3.20', command: ['/bin/sh', '-c', removalCleanupScript()], volumeMounts: [{ name: 'host', mountPath: '/host/var/lib/rancher' }],
            }],
            volumes: [{ name: 'host', hostPath: { path: '/var/lib/rancher', type: 'Directory' } }],
          },
        }),
      });
    } catch (e: Json) {
      throw new Stall({
        id: 'cleanup', what: 'Workbench couldn\'t start the pod that deletes the folders on the node.', quote: installQuote(e?.message || e), fix: 'Press Retry removal, or choose Finish without deleting the folders. They are under /var/lib/rancher.',
      });
    }
    const finished = await until(async() => ['Succeeded', 'Failed'].includes((await get(path))?.status?.phase), 3 * 60_000);
    const pod = await get(path).catch(() => null);
    // The log is text, not JSON, so it is read with fetch itself (devFetch parses JSON).
    const log = await fetch(`${ LOCAL }${ path }/log`, { headers: { Accept: 'text/plain' } }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
    const freed = Number((/freed (\d+)/.exec(String(log || '')) || [])[1] || 0);

    await del(path);
    if (!finished || pod?.status?.phase !== 'Succeeded') {
      throw new Stall({
        id: 'cleanup', what: 'Workbench couldn\'t start the pod that deletes the folders on the node.', quote: installQuote(pod?.status?.message || pod?.status?.phase || 'It did not finish in three minutes.'), fix: 'Press Retry removal, or choose Finish without deleting the folders. They are under /var/lib/rancher.',
      });
    }
    removalState.facts.folderBytes = freed;

    return '';
  },

  async tokens() {
    const tokens = await devFetch('/v3/tokens?limit=-1', { timeoutMs: 10_000 }).then((r: Json) => r?.data || []).catch(() => []);
    let n = 0;

    for (const t of tokens.filter(removalTokenIsDev)) {
      await devFetch(`/v3/tokens/${ t.id || t.name }`, { method: 'DELETE', timeoutMs: 10_000 }).catch(() => undefined);
      n++;
    }
    removalState.facts.tokens = n || removalState.facts.tokens;

    return '';
  },

  async extension() {
    if (removalState.choices.reinstall) {
      await clearRecord();

      return '';
    }
    await devFetch('/v1/catalog.cattle.io.apps/cattle-ui-plugin-system/dev-extension?action=uninstall', { method: 'POST', body: JSON.stringify({}), timeoutMs: 30_000 });
    // Removed only once Rancher's uninstall has taken the UIPlugin away: a Reload before that still loads Dev (seen on
    // P2's run, where Reload came 11 s before the operation finished).
    const gone = await until(async() => !(await devFetch(PLUGIN_PATH, { timeoutMs: 10_000 }).then(() => true).catch((e: Json) => Number(e?.status) !== 404)), 3 * 60_000);

    if (!gone) {
      throw new Stall({
        id: 'extension', what: 'Rancher did not finish uninstalling the extension.', quote: '', fix: 'Open Rancher\'s Extensions page: if Workbench is still listed there, uninstall it there, then press Retry removal.',
      });
    }

    return '';
  },
};

function rowsFor(choices: Json): Json[] {
  return removalRows({ clouds: (removalState.facts.clouds || []).length, keepFolders: !!choices.keepFolders, reinstall: !!choices.reinstall }).map((r: Json) => ({
    ...r, label: r.label, status: 'pending', startedAt: 0, tookMs: 0, failure: null, words: '', running: r.running || '', resourceLabel: '', href: '',
  }));
}

let running: Promise<void> | null = null;

/** Run every row not done yet, in order; stops at a row that stalls (2.4) and never reports Removed past it. */
async function run(): Promise<void> {
  if (running) {
    return running;
  }
  running = (async() => {
    for (const row of removalState.rows) {
      if (row.status === 'ready') {
        continue;
      }
      if (row.keep && row.id !== 'extension') {
        row.status = 'ready';
        row.words = removalDoneWords(row, removalState.facts);
        await record();
        continue;
      }
      row.status = 'running';
      row.failure = null;
      row.startedAt = Date.now();
      if (row.id !== 'extension') {
        await record();
      }
      try {
        await STEPS[row.id]();
        row.tookMs = Date.now() - row.startedAt;
        row.status = 'ready';
        row.words = removalDoneWords(row, { ...removalState.facts, cloudsChoice: removalState.choices.cloudsChoice, namespaces: [AGENT_NS, DEV_SYSTEM_NAMESPACE], clouds: (removalState.facts.clouds || []).length });
        if (row.id !== 'extension') {
          await record();
        }
      } catch (e: Json) {
        row.status = 'failed';
        row.failure = e instanceof Stall ? e.failure : {
          id: 'refused', what: `Rancher refused to delete what the ${ row.label.toLowerCase() } row removes.`, quote: installQuote(e?.message || e), fix: 'Your account could not delete it. Removal needs a Rancher administrator.',
        };
        await record();

        return;
      }
    }
    removalState.finishedAt = Date.now();
    removalState.done = true;
    // A later install is a first install (R33): this browser shows the "Dev is installed" notice again, and the agent's
    // drawer, whose pod is gone, is closed rather than opened over the next setup's card.
    if (!removalState.choices.reinstall) {
      try {
        window.localStorage.removeItem('dev.installed-notice');
      } catch {
        // Nothing kept, nothing to clear.
      }
    }
    writeDrawerState({ ...readDrawerState(), open: false });
    removalState.stays = removalStays({
      repo: removalState.facts.repo, keepFolders: !!removalState.choices.keepFolders, clouds: removalState.facts.clouds || [], cloudsChoice: removalState.choices.cloudsChoice,
    });
  })().finally(() => {
    running = null;
  });

  return running;
}

/** Remove Dev (R25 to R29): the choices from the sheet, and the facts it was opened with. */
export async function startRemoval(choices: { keepFolders: boolean; cloudsChoice: string; reinstall: boolean; from?: string }, facts: Json): Promise<void> {
  removalState.choices = { ...choices };
  removalState.facts = { ...facts };
  removalState.startedAt = Date.now();
  removalState.active = true;
  removalState.done = false;
  removalState.rows = rowsFor(choices);
  await record();
  await run();
}

/** Retry removal: the rows from the one that stalled, as many times as it is pressed. */
export async function retryRemoval(): Promise<void> {
  if (removalState.retrying) {
    return;
  }
  removalState.retrying = true;
  try {
    for (const row of removalState.rows) {
      if (row.status === 'failed') {
        row.status = 'pending';
      }
    }
    await run();
  } finally {
    removalState.retrying = false;
  }
}

/** "Finish without deleting the folders" (2.4, row 8): keep them, and go on. */
export async function finishKeepingFolders(): Promise<void> {
  removalState.choices = { ...removalState.choices, keepFolders: true };
  const row = removalState.rows.find((r: Json) => r.id === 'folders');

  if (row) {
    row.keep = true;
    row.status = 'pending';
  }
  await retryRemoval();
}

/** A page that finds a removal recorded on the UIPlugin carries it on (A2), from the rows it says are done. */
async function resume(): Promise<void> {
  const plugin = await devFetch(PLUGIN_PATH, { timeoutMs: 10_000 }).catch(() => null);
  const state = removalStateOf(plugin);

  if (!state || removalState.active) {
    return;
  }
  removalState.choices = state.choices || {};
  removalState.facts = state.facts || {};
  removalState.startedAt = Number(state.startedAt) || Date.now();
  removalState.active = true;
  removalState.rows = rowsFor(removalState.choices).map((r: Json) => {
    const was = state.rows?.[r.id];

    return was?.status === 'ready' ? {
      ...r, status: 'ready', tookMs: was.tookMs || 0, words: was.words || '',
    } : r;
  });
  await run();
}

registerRemovalResume(() => {
  resume().catch(() => undefined);
});
