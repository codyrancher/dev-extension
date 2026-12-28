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
  REMOVAL_ANNOTATION, FOLDERS_KEPT_ANNOTATION, removalRows, removalForeign, removalKeepTypes, removalEc2, removalTokenIsDev, removalStays, removalDoneWords,
  removalStateOf, removalCleanupScript, removalKeyFolders, removalKeysScript, REMOVAL_KEPT_RUNNING,
} from './install-removal.mjs';
import { installQuote } from './install-messages.mjs';
import { PLUGIN_PATH } from './install-setup';
import { registerRemovalResume } from './install-gate';
import { findChartRepo } from './release-repo';
import { listMachines, removeMachine } from './machines-api';
import { machineKeyComment } from './machine-words.mjs';
import { FLEET_TLS_SETTING, FLEET_TLS_SYSTEM_STORE } from './fleet-tls.mjs';
import { readDrawerState, writeDrawerState } from './drawer';
import { identityOf, identityTitle } from './workspace-identity.mjs';
import { meRecordNamespace } from './me-record.mjs';
import { WORKSPACE_TITLE_ANNOTATION } from './config/constants';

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

/** What a delete that finds nothing there means here: done. Anything else is thrown on. */
function ignoreGone(e: Json): void {
  if (Number(e?.status) !== 404) {
    throw e;
  }
}

async function del(path: string): Promise<void> {
  await devFetch(`${ LOCAL }${ path }`, { method: 'DELETE', timeoutMs: 15_000 }).catch(ignoreGone);
}

/** What a list holds, `[]` when the type is not there. A list that could not be read throws: to a removal, empty means gone. */
const list = async(path: string, accept?: string): Promise<Json[]> => (await get(path, accept))?.items || [];

const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';

/** Whether an installation is a Rancher in a cloud: one of the rancher apps (only those Dev made, R26 via A5's sign-off). */
const isCloud = (i: Json): boolean => ['rancher-single', 'rancher-ha'].includes(i?.spec?.app || i?.metadata?.labels?.['dev.rancher.io/app']);

/** The installations this removal deletes: Dev's own, and never one somebody made from an App of their own. */
const ownInstances = async(): Promise<Json[]> => (await list(INSTANCES)).filter((i) => isCloud(i) || !removalForeign(i, INSTALL_APPS));

/** Take the cleanup finalizer off an installation: what holds it until a page or dev-api has deleted what it owns. */
async function releaseInstance(i: Json): Promise<void> {
  const finalizers: string[] = i.metadata?.finalizers || [];

  if (finalizers.includes('appsplus.io/cleanup')) {
    await devFetch(`${ LOCAL }${ INSTANCES }/${ i.metadata.name }`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/merge-patch+json' },
      body:    JSON.stringify({ metadata: { finalizers: finalizers.filter((f) => f !== 'appsplus.io/cleanup') } }),
    });
  }
}

/**
 * Delete one installation. A Rancher's cluster and its Bundles are owned by its installation, so Kubernetes deletes
 * them, and the machine in AWS, along with it. One the person chose to leave running is deleted as an orphaning
 * delete, which lets go of them; its finalizer goes first, since a page that sees it held deletes the cluster itself.
 */
async function deleteInstance(i: Json): Promise<void> {
  if (isCloud(i)) {
    await releaseInstance(i);
  }
  await del(`${ INSTANCES }/${ i.metadata.name }${ isCloud(i) && removalState.choices.cloudsChoice !== 'delete' ? '?propagationPolicy=Orphan' : '' }`);
}

/** What a person is called: by their record, else (they never opened Workbench) by Rancher. */
function personNamed(record: Json, users: Json[]): string {
  const user = users.find((u) => meRecordNamespace(u.id) === record.metadata.namespace);
  let named = '';

  try {
    named = JSON.parse(record.data['person.json']).displayName;
  } catch {
    // A record that cannot be read names nobody.
  }

  return String(named || user?.name || user?.username || 'Someone without a name here');
}

/** How many volumes Workbench made for its trees. */
const treeVolumes = async(): Promise<number> => (await list('/api/v1/persistentvolumes')).filter((v) => v.spec?.storageClassName === 'workbench-tree').length;

/**
 * What the review sheet lists, read from the cluster when it opens (R25). Nothing is written. The counts are of what
 * exists: a group with nothing in it is not listed. A read that failed is named in `unread`, so it is not taken for none.
 */
export async function readRemovalFacts(): Promise<Json> {
  const unread: string[] = [];
  const orElse = <T>(read: Promise<T>, none: T, what = ''): Promise<T> => read.catch(() => {
    if (what) {
      unread.push(what);
    }

    return none;
  });
  const count = (items: Promise<Json[]>, what = ''): Promise<Json[]> => orElse(items, [], what);
  const [instances, apps, secrets, tokens, repo, devDeployments, agentDeployments, configMaps, clusterRoles, clusterBindings, records, users, mine, projects, volumes, tls, apiService, types] = await Promise.all([
    count(list(INSTANCES), 'the workspaces'),
    count(list('/apis/appsplus.io/v1alpha1/apps')),
    // The stores are only counted, by name: their metadata, never their data (multi-user P1.13).
    count(list(`/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/secrets`, K8S_METADATA_ONLY)),
    count(devFetch('/v3/tokens?limit=-1', { timeoutMs: 10_000 }).then((r: Json) => r?.data || []), 'your API tokens'),
    findChartRepo().catch(() => ''),
    count(list(`/apis/apps/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/deployments`)),
    count(list(`/apis/apps/v1/namespaces/${ AGENT_NS }/deployments`)),
    count(list(`/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/configmaps`)),
    count(list('/apis/rbac.authorization.k8s.io/v1/clusterroles')),
    count(list('/apis/rbac.authorization.k8s.io/v1/clusterrolebindings')),
    count(list(`/api/v1/configmaps?labelSelector=${ encodeURIComponent('dev.rancher.io/kind in (rancher-ec2,person-record,machine,machine-workspace)') }`), 'the machines and the Ranchers made on EC2'),
    count(devFetch('/v3/users?limit=-1', { timeoutMs: 10_000 }).then((r: Json) => r?.data || [])),
    // The administrator's own, by name; another person's are only counted, as dev-api tells an administrator nothing of them.
    listMachines().catch(() => null),
    count(list('/apis/management.cattle.io/v3/namespaces/local/projects?labelSelector=dev.rancher.io%2Fkind%3Dperson-project'), 'the projects'),
    orElse(treeVolumes(), 0, 'the volumes'),
    get(`/apis/management.cattle.io/v3/settings/${ FLEET_TLS_SETTING }`).catch(() => null),
    get(`/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`).catch(() => undefined),
    get('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/apps.appsplus.io').catch(() => undefined),
  ]);
  const namespacesFound = (await Promise.all([AGENT_NS, DEV_SYSTEM_NAMESPACE].map(async(ns) => ((await get(`/api/v1/namespaces/${ ns }`).catch(() => undefined)) === null ? '' : ns))))
    .filter(Boolean);
  const others = instances.filter((i) => !isCloud(i) && !removalForeign(i, INSTALL_APPS));
  const appOf = (i: Json) => i?.spec?.app || i?.metadata?.labels?.['dev.rancher.io/app'] || '';
  const previews = others.filter((i) => appOf(i) === 'dashboard-preview').length;
  const shares = others.filter((i) => appOf(i) === 'rancher-share').length;
  const workspaces = others.filter((i) => !['dashboard-preview', 'rancher-share'].includes(appOf(i)));
  const kind = (k: string) => records.filter((c) => c.metadata?.labels?.['dev.rancher.io/kind'] === k);
  const ownMachines: Json[] = mine || [];

  if (!mine && kind('machine').length) {
    unread.push('which machines are yours');
  }
  // Added and never signed in to: Workbench's key was never seen to be on it.
  const adding = new Set(kind('machine').filter((c) => c.data?.adding).map((c) => c.data.id));
  const people = kind('person-record').map((c) => ({
    name:       personNamed(c, users),
    workspaces: workspaces.filter((i) => i.metadata?.labels?.['dev.rancher.io/owner'] && i.metadata.labels['dev.rancher.io/owner'] === c.metadata.labels?.['dev.rancher.io/owner']).length,
    machines:   kind('machine').filter((m) => m.metadata.namespace === c.metadata.namespace).length,
  }));
  const created = [...installCreates().flatMap((i) => i.objects), ...installAccessObjects()];
  // The roles that exist of those setup creates; what could not be read counts as there.
  const existing = new Set([...clusterRoles.map((r: Json) => `ClusterRole ${ r.metadata?.name }`), ...clusterBindings.map((r: Json) => `ClusterRoleBinding ${ r.metadata?.name }`)]);
  const roles = created.filter((o) => (o.kind === 'ClusterRole' || o.kind === 'ClusterRoleBinding') && (!existing.size || existing.has(`${ o.kind } ${ o.name }`))).length;
  const keep = removalKeepTypes({ apps, instances, devApps: INSTALL_APPS } as Json);
  const ec2: Json[] = [...kind('rancher-ec2'), ...configMaps.filter((c: Json) => c.metadata?.name === 'dev-rancher-ec2')].flatMap(removalEc2);

  return {
    workspaces:        workspaces.length,
    // What readRemovalHolds asks each about; `lte-pr-<n>` is a pull request's, whose own commits are on GitHub.
    checkouts:         workspaces.map((i) => ({ name: i.metadata.name, title: i.metadata.annotations?.[WORKSPACE_TITLE_ANNOTATION] || '', repo: i.spec?.values?.repo || 'rancher/dashboard', pr: identityOf(i).pr })),
    previews,
    shares,
    clouds:            instances.filter(isCloud).map((i) => ({
      name: i.metadata.name, type: i.spec?.values?.instanceType || i.spec?.values?.size || '', region: i.spec?.values?.region || '',
    })),
    // From before multi-user, a person is their store in dev-system.
    people:            people.length || secrets.filter((s: Json) => /^dev-secrets-/.test(s.metadata?.name || '')).length,
    perPerson:         people,
    machines:          Math.max(kind('machine').length, ownMachines.length),
    machineWorkspaces: kind('machine-workspace').length,
    ownMachines:       ownMachines.map((m: Json) => ({ id: m.id, name: m.name, line: adding.has(m.id) ? '' : machineKeyComment(m) })),
    projects:          projects.filter((p: Json) => p.metadata?.labels?.['dev.rancher.io/kind'] === 'person-project').map((p: Json) => p.spec?.displayName || p.metadata.name),
    volumes,
    tlsSystemStore:    tls?.value === FLEET_TLS_SYSTEM_STORE,
    unread,
    roles,
    services:          [...devDeployments, ...agentDeployments].map((d: Json) => d.metadata?.name),
    settings:          configMaps.filter((c: Json) => /^dev-(settings|my-work|prefs-)/.test(c.metadata?.name || '')).length,
    apiService:        apiService !== null,
    types:             types !== null,
    tokens:            tokens.filter(removalTokenIsDev).length,
    keepTypes:         keep.keep,
    ec2:               ec2.filter((i, at) => ec2.findIndex((x) => x.name === i.name) === at),
    repo,
    namespaces:        [AGENT_NS, DEV_SYSTEM_NAMESPACE],
    namespacesFound,
    folderBytes:       0,
  };
}

/**
 * What the workspaces hold that GitHub does not, by asking each checkout as a workspace's own delete does: those with
 * something, and those that could not be asked, by the title Workspaces has for each. Four at a time, so a Rancher with
 * many is not swamped.
 */
export async function readRemovalHolds(checkouts: { name: string; title: string; repo: string; pr: number }[]): Promise<{ unpushed: { name: string; what: string }[]; unchecked: string[] }> {
  const { workspaceHolds } = await import('./workspace-tools');
  const { onlyHere } = await import('./workspace-holds.mjs');
  const { knownStatus } = await import('./workspace-status');
  const waiting = [...checkouts];
  const unpushed: { name: string; what: string }[] = [];
  const unchecked: string[] = [];

  await Promise.all([1, 2, 3, 4].map(async() => {
    for (let c = waiting.shift(); c; c = waiting.shift()) {
      const name = identityTitle(c, knownStatus(c.name)?.title || '');
      const holds = await workspaceHolds(c.name, c.pr ? { repo: c.repo, pr: c.pr } : {}).catch(() => null);

      if (!holds?.known) {
        unchecked.push(name);
      } else if (onlyHere(holds)) {
        unpushed.push({ name, what: onlyHere(holds) });
      }
    }
  }));

  return { unpushed, unchecked };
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

/**
 * What the next setup reads on the node: that an earlier Workbench left its folders there, or nothing once they are
 * deleted. Tried for a few seconds, and no reason to stop a removal: without it a setup brings them back and only says less.
 */
async function noteFolders(kept: boolean): Promise<void> {
  await until(async() => {
    const node = (await list('/api/v1/nodes'))[0]?.metadata?.name;

    await devFetch(`${ LOCAL }/api/v1/nodes/${ node }`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/merge-patch+json' },
      body:    JSON.stringify({ metadata: { annotations: { [FOLDERS_KEPT_ANNOTATION]: kept ? JSON.stringify({ at: new Date().toISOString() }) : null } } }),
    });

    return true;
  }, 10_000);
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

/**
 * End what runs on the administrator's own machines, while dev-api can still reach them. One that is off holds nothing
 * up: it is named among what stays.
 */
async function leaveMachines(): Promise<void> {
  const left = new Set<string>(removalState.facts.machinesLeft || []);

  await Promise.all((removalState.facts.ownMachines || []).map(async(m: Json) => {
    try {
      const { notEnded } = await removeMachine(m.id);

      left[notEnded?.length ? 'add' : 'delete'](m.name);
    } catch (e: Json) {
      // Gone already: what an earlier try found out about it stands.
      if (Number(e?.status) !== 404) {
        left.add(m.name);
      }
    }
  }));
  removalState.facts.machinesLeft = [...left];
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
const nodePodPath = (name: string): string => `/api/v1/namespaces/default/pods/${ name }`;

/**
 * Start a short-lived pod that runs `script` over the folders on the node. One still running, from before a reload or a
 * Retry, is waited for rather than started over.
 */
async function startNodePod(name: string, script: string, row: Json): Promise<void> {
  const node = (await list('/api/v1/nodes'))[0]?.metadata?.name;
  const path = nodePodPath(name);
  const found = await get(path);

  if (found?.status?.phase === 'Running') {
    row.startedAt = Date.parse(found.status.startTime) || row.startedAt;

    return;
  }
  await del(path);
  await until(async() => !(await get(path)), 30_000);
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
          name: 'remove', image: 'alpine:3.20', command: ['/bin/sh', '-c', script], volumeMounts: [{ name: 'host', mountPath: '/host/var/lib/rancher' }],
        }],
        volumes: [{ name: 'host', hostPath: { path: '/var/lib/rancher', type: 'Directory' } }],
      },
    }),
  });
}

/** How that pod ended and what it printed, once it did; it has three minutes to start and `ms` in all. It is gone then. */
async function nodePodEnded(name: string, ms: number): Promise<{ pod: Json; log: string }> {
  const path = nodePodPath(name);
  const startBy = Date.now() + 3 * 60_000;
  let pod: Json = null;

  await until(async() => {
    pod = await get(path);

    return !pod || ['Succeeded', 'Failed'].includes(pod.status?.phase) || (pod.status?.phase !== 'Running' && Date.now() >= startBy);
  }, ms);
  // The log is text, not JSON, so it is read with fetch itself (devFetch parses JSON), and with no Accept: Kubernetes answers
  // 406 to one that asks for text/plain.
  const log = await fetch(`${ LOCAL }${ path }/log`).then((r) => (r.ok ? r.text() : '')).catch(() => '');

  await del(path);

  return { pod, log: String(log || '') };
}

/**
 * The keys and passwords saved for people's machines, deleted from folders that are kept. The machines are left by now
 * (leaveMachines), which needs them, and the pods that write them are gone. What could not be deleted is said in the last
 * card, by its place, and holds nothing up.
 */
async function deleteMachineKeys(row: Json): Promise<void> {
  const name = 'dev-remove-machine-keys';

  removalState.facts.machineKeysLeft = removalKeyFolders();
  try {
    await startNodePod(name, removalKeysScript(), row);
    const { pod, log } = await nodePodEnded(name, 5 * 60_000);
    const left = [...log.matchAll(/^left (.+)$/gm)].map((m) => m[1]);

    // One that ended says what is left. One that did not, or failed without a word, may have deleted nothing.
    if (pod?.status?.phase === 'Succeeded' || (pod?.status?.phase === 'Failed' && left.length)) {
      removalState.facts.machineKeysLeft = left;
    }
  } catch {
    // Said in the last card, with every place they can be in.
  }
}

const STEPS: Record<string, (row: Json) => Promise<string>> = {
  async clouds() {
    if (removalState.choices.cloudsChoice !== 'delete') {
      return '';
    }
    for (const i of (await list(INSTANCES)).filter(isCloud)) {
      await deleteInstance(i);
    }
    // The installation goes at once and its cluster minutes later, with the machine: the cluster is what is waited for.
    const names = (removalState.facts.clouds || []).map((c: Json) => c.name);
    let left: string[] = names;
    const went = await until(async() => {
      left = (await list('/apis/provisioning.cattle.io/v1/clusters')).map((c: Json) => c.metadata?.labels?.['appsplus.io/instance']).filter((name: string) => names.includes(name));

      return !left.length;
    }, 10 * 60_000);

    if (!went) {
      throw new Stall({
        id: 'cloud', what: `AWS did not delete ${ left[0] || 'a Rancher' }.`, quote: '', fix: 'Delete it in the AWS console, then press Retry removal.',
      });
    }

    return '';
  },

  async workspaces() {
    await leaveMachines();
    for (const i of await ownInstances()) {
      await deleteInstance(i);
    }
    // The Kubernetes API honors labelSelector; the label is checked here too, so a list that did not select deletes no
    // namespace of anybody else's.
    for (const ns of await list('/api/v1/namespaces?labelSelector=dev.rancher.io%2Fworkspace')) {
      if (ns.metadata?.labels?.['dev.rancher.io/workspace'] !== undefined) {
        await del(`/api/v1/namespaces/${ ns.metadata.name }`);
      }
    }
    const gone = async() => !(await ownInstances()).length;

    if (!await until(gone, 3 * 60_000)) {
      // dev-api finishes these deletes, and the next rows take it away: what it has not finished is let go of here, so
      // nothing stays half deleted for good, holding the workspace types with it.
      for (const i of await ownInstances()) {
        await releaseInstance(i);
      }
      if (!await until(gone, 30_000)) {
        throw new Stall({
          id: 'workspaces', what: 'Some workspaces are still being deleted.', quote: (await ownInstances()).map((i) => i.metadata.name).join(', ').slice(0, 300), fix: 'It may still finish. Press Retry removal to look again.',
        });
      }
    }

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
    const templates = objects.filter((o) => o.kind === 'RoleTemplate').map((o) => o.name);
    const bindings = async() => (await list('/apis/management.cattle.io/v3/projectroletemplatebindings')).filter((b) => templates.includes(b.roleTemplateName));

    // Rancher finishes deleting a binding only while the role template it names is there. One left behind would keep its
    // project from ever being deleted, so the bindings go first.
    for (const b of await bindings()) {
      await del(`/apis/management.cattle.io/v3/namespaces/${ b.metadata.namespace }/projectroletemplatebindings/${ b.metadata.name }`);
    }
    if (!await until(async() => !(await bindings()).length, 60_000)) {
      throw new Stall({
        id: 'bindings', what: 'Rancher is still removing people\'s access to their projects.', quote: '', fix: 'It may still finish. Press Retry removal to look again.',
      });
    }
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
      apps: await list('/apis/appsplus.io/v1alpha1/apps'), instances: await list(INSTANCES), devApps: INSTALL_APPS,
    } as Json);

    removalState.facts.keepTypes = keep.keep;
    if (!keep.keep) {
      await del('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/appinstances.appsplus.io');
      await del('/apis/apiextensions.k8s.io/v1/customresourcedefinitions/apps.appsplus.io');
    }

    return '';
  },

  async folders(row) {
    const name = 'dev-remove-folders';

    try {
      await startNodePod(name, removalCleanupScript(), row);
    } catch (e: Json) {
      throw new Stall({
        id: 'cleanup', what: 'Workbench couldn\'t start the pod that deletes the folders on the node.', quote: installQuote(e?.message || e), fix: 'Press Retry removal, or choose Finish without deleting the folders. They are under /var/lib/rancher.',
      });
    }
    // Once it runs it is given what it needs: a node much used took longer than three minutes (V37).
    const { pod, log } = await nodePodEnded(name, 60 * 60_000);
    const freed = Number((/freed (\d+)/.exec(log) || [])[1] || 0);
    const phase = pod?.status?.phase;

    if (phase !== 'Succeeded') {
      const waits = pod?.status?.containerStatuses?.[0]?.state?.waiting;

      throw new Stall({
        id:    'cleanup',
        what:  phase === 'Pending' ? 'Workbench couldn\'t start the pod that deletes the folders on the node.' : 'The folders on the node are not all deleted.',
        quote: installQuote(waits?.message || waits?.reason || pod?.status?.message || log.trim().split('\n').pop() || (phase === 'Running' ? 'Still deleting after an hour.' : 'The pod that deletes them ended early.')),
        fix:   'Press Retry removal, or choose Finish without deleting the folders. They are under /var/lib/rancher.',
      });
    }
    removalState.facts.folderBytes = freed;
    await noteFolders(false);

    return '';
  },

  async tokens() {
    const tokens = ((await devFetch('/v3/tokens?limit=-1', { timeoutMs: 10_000 }))?.data || []).filter(removalTokenIsDev);

    for (const t of tokens) {
      await devFetch(`/v3/tokens/${ t.id || t.name }`, { method: 'DELETE', timeoutMs: 10_000 }).catch(ignoreGone);
    }
    removalState.facts.tokens = tokens.length || removalState.facts.tokens;

    return '';
  },

  async extension() {
    if (removalState.choices.reinstall) {
      await clearRecord();

      return '';
    }
    // Already uninstalled is done, so Retry removal after a slow uninstall finishes rather than failing on it for good.
    await devFetch('/v1/catalog.cattle.io.apps/cattle-ui-plugin-system/dev-extension?action=uninstall', { method: 'POST', body: JSON.stringify({}), timeoutMs: 30_000 }).catch(ignoreGone);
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
      // The folders: the only row beside the extension's that is ever kept.
      if (row.keep && row.id !== 'extension') {
        Object.assign(row, {
          status: 'running', startedAt: Date.now(), failure: null, running: REMOVAL_KEPT_RUNNING,
        });
        await noteFolders(true);
        await deleteMachineKeys(row);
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
        await STEPS[row.id](row);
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
    // Counted again: what stays is what is there now, and more can have been made since the sheet was opened.
    removalState.facts.volumes = await treeVolumes().catch(() => removalState.facts.volumes);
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
    removalState.stays = removalStays({ ...removalState.facts, ...removalState.choices });
  })().finally(() => {
    running = null;
  });

  return running;
}

/** Remove Dev (R25 to R29): the choices from the sheet, and the facts it was opened with. */
export async function startRemoval(choices: { keepFolders: boolean; cloudsChoice: string; reinstall: boolean; from?: string }, facts: Json): Promise<void> {
  removalState.choices = { ...choices };
  // Everyone who can read the UIPlugin can read its record: what only the sheet draws is not kept there.
  removalState.facts = { ...facts, perPerson: undefined, checkouts: undefined, unpushed: undefined, unchecked: undefined };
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
