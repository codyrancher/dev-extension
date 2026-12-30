// One agent pod per person (multi-user phase 3, P3.2; designs/multi-user/phase3-plan.md, 2.1 and decisions 2 to 6),
// as pure builders and rules: every object of a person's pod, its state, the idle rule, and what to do to it.
// server.mjs reads the cluster, asks personPodActions what to send, and sends it.
//
// Only a pod phase 3 starts is ever acted on. The adopted pod, `dev-agents/agent`, keeps its shape, its node-wide jobs
// and its conversations: personPodNamespace answers '' for its person, so nothing here makes them a Deployment, stops
// theirs or reaches into `dev-agents` (decision 4). A new pod has the S17 shape whoever its person is (decision 2, Q1):
// no privilege, no host network, no ClusterRoleBinding, and the mounts its person's work needs and no more. A tree
// reaches it by its own mount, never by the parent every tree is under.
//
// Every act is on the Deployment by name: started and stopped by `spec.replicas` (N=16), never by a pod list, so a
// stop cannot reach a pod that is not the one it means. A change to the pod's template (a new tree) restarts it, so it
// lands only while no conversation of the person's is working or asking and no run of theirs is live, unless they
// say restart now (decision 6; design review 7.1: an open terminal or chat does not hold it, it reconnects). The idle
// stop also waits for streams opened in the last two hours (decision 5). A tree only removed restarts nothing: it goes
// at the next start. Trees are `Directory` volumes, so a pod never makes a folder on the node, and a deleted
// workspace never comes back as an empty one (plan rev 1).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personPod` or `PERSON_POD_`.
import { personIdNamespace, PERSON_ID_STORE_SECRET } from '../person-id.mjs';
import { startNoRoom } from '../workspace-start.mjs';
import { AGENT_PLACES_NAMES, agentPlacesAdopted } from './agent-places.mjs';
import { networkPoliciesAgentsApi } from './network-policies.mjs';

/** The Deployment, its account, its Role and its container: one name, as in `dev-agents`. */
export const PERSON_POD_NAME = 'agent';
/** The label a person's pod carries, on the Deployment and its template; caller-class.mjs places by it (2.2). */
export const PERSON_POD_KIND = { key: 'dev.rancher.io/kind', value: 'agent-pod' };
/** The copy of `dev-agents/agent`'s seed: a ConfigMap volume comes only from the pod's own namespace. */
export const PERSON_POD_SEED = 'agent-seed';
/** agents-api, as the adopted pod's Service names it (agent.ts). */
export const PERSON_POD_SERVICE = 'agents-api';
export const PERSON_POD_PORT = 8111;
/**
 * The person's machine keys and passwords, which their pod keeps here beside its disk copy (seed/agent/machine-ssh.mjs).
 * Made empty with the pod: its Role grants `get` and `patch` on it by name, and a `create` cannot be held to one name.
 */
export const PERSON_POD_MACHINES_SECRET = 'machine-credentials';
export const PERSON_POD_IMAGE = 'node:24';
/** Where the pod sees its home and the shared CLI tools (D2). */
export const PERSON_POD_MOUNTS = { home: '/workspace', tools: '/opt/dev-tools', seed: '/seed', trees: '/workspaces' };
/** Decision 5: two hours with nothing running. */
export const PERSON_POD_IDLE_MS = 2 * 60 * 60_000;
/**
 * What the Deployment says of itself: its template's hash without the trees, the trees that template mounts, when its
 * last start or restart began and which it was (`start` or `restart`, so a reload still knows it is slow); the seed
 * copy's hash.
 */
export const PERSON_POD_ANNOTATIONS = {
  template: 'dev.rancher.io/template',
  trees:    'dev.rancher.io/trees',
  since:    'dev.rancher.io/since',
  began:    'dev.rancher.io/began',
  seed:     'dev.rancher.io/seed',
  // The Workbench version that first made the pod (P3.12): written when its Deployment is made and never after, so Go
  // back's sheet can tell whether a release it goes back to knows phase 3's pods. Not in the template's hash.
  version:  'dev.rancher.io/version',
};
/**
 * A conversation a restart would cut off (agents-listing.mjs's states, by the word GET /me/agent says): working, or
 * stopped on a question to the person, which a restart would drop.
 */
export const PERSON_POD_TURNS = { working: 'working', input: 'asking' };
/** The Role and RoleBinding in a workspace's namespaces that let a person's pod run commands there (projectMembersExecPlace). */
export const PERSON_POD_EXEC = 'dev-agent-exec';
/**
 * Why a pod did not start, as a code the page words (design review 4.3; plan 2.1 rev 1), by what its container waits
 * for. A container waiting for one of these will not start by waiting longer.
 */
export const PERSON_POD_REASONS = {
  ErrImagePull: 'image', ImagePullBackOff: 'image', InvalidImageName: 'image', CrashLoopBackOff: 'crashed', RunContainerError: 'crashed', CreateContainerError: 'crashed', CreateContainerConfigError: 'missing',
};
/** How long a start may take before it is said to have failed (`timeout`), with nothing else known. */
export const PERSON_POD_TIMEOUT_MS = 5 * 60_000;
/** The ConfigMap in the person's namespace that holds the conversations waiting for a restart (plan 2.1 rev 1). */
export const PERSON_POD_WAITING = 'agent-waiting';

const PERSON_POD_MANAGED = { 'app.kubernetes.io/managed-by': 'dev-api' };
/** The node's git store, under the trees' root (lte.ts TREE_STORE): a tree's alternates name its objects. */
const PERSON_POD_STORE = '.store/git/dashboard.git/objects';

/**
 * The namespace `person`'s own pod is in, or '' when they have none to act on: the adopted person, whose pod is
 * `dev-agents/agent`, and anyone who is not a Rancher user.
 */
export function personPodNamespace(person) {
  return !person || agentPlacesAdopted(person) ? '' : personIdNamespace(String(person.userId || ''));
}

/** A short hash of a text, to tell a changed template or seed from the one written (not for anything secret). */
export function personPodHash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);

    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0'));
}

/** A tree others own, in the list of those a pod mounts: `<ws>/.home`, where the pod has an empty folder instead of the owner's home. */
const PERSON_POD_OTHERS = '/.home';
export const personPodOthers = (workspace) => `${ workspace }${ PERSON_POD_OTHERS }`;
const personPodTreeOf = (entry) => entry.replace(PERSON_POD_OTHERS, '');

/**
 * Each tree by its own mount, `/workspaces/<ws>`, and the git store's objects once, read-only, as a tree's alternates
 * name them (lte.ts treeVolumes, with no caches). A volume name is `t-<ws>`: a workspace name fits a namespace
 * `dev-<ws>`, so this fits a volume name's 63. A pane here is uid 1000, as a tree's owner is, so no mode of a file
 * could keep a collaborator's agent out of the owner's home: it is not in the pod at all (V108).
 */
export function personPodTrees(trees, treesRoot) {
  const names = [...new Set((trees || []).map(String).filter((t) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\/\.home)?$/.test(t)))].sort();
  const others = names.filter((entry) => entry.endsWith(PERSON_POD_OTHERS));
  const volumes = names.map(personPodTreeOf).map((t) => ({ name: `t-${ t }`, hostPath: { path: `${ treesRoot }/${ t }`, type: 'Directory' } }));
  const mounts = names.map(personPodTreeOf).map((t) => ({ name: `t-${ t }`, mountPath: `${ PERSON_POD_MOUNTS.trees }/${ t }` }));

  if (others.length) {
    volumes.push({ name: 'others-homes', emptyDir: {} });
    mounts.push(...others.map((entry) => ({ name: 'others-homes', mountPath: `${ PERSON_POD_MOUNTS.trees }/${ entry }`, subPath: personPodTreeOf(entry) })));
  }
  if (names.length) {
    volumes.push({ name: 'store-objects', hostPath: { path: `${ treesRoot }/${ PERSON_POD_STORE }`, type: 'Directory' } });
    mounts.push({ name: 'store-objects', mountPath: `${ PERSON_POD_MOUNTS.trees }/${ PERSON_POD_STORE }`, readOnly: true });
  }

  return { names, volumes, mounts };
}

/**
 * The Deployment. `nodeRoot` is the node's Workbench folder (its `users/` holds each home, its `tools/` the shared CLI
 * binaries the adopted pod fills), `treesRoot` the node's trees. No requests or limits (D2).
 */
export function personPodDeployment({
  userId, nodeRoot, treesRoot, trees = [], replicas = 0,
}) {
  const namespace = personIdNamespace(String(userId || ''));
  const labels = { app: PERSON_POD_NAME, [PERSON_POD_KIND.key]: PERSON_POD_KIND.value };
  const template = {
    metadata: { labels },
    spec:     {
      serviceAccountName: PERSON_POD_NAME,
      hostNetwork:        false,
      containers:         [{
        name:            PERSON_POD_NAME,
        image:           PERSON_POD_IMAGE,
        // `sh`, not the script: the seed is a ConfigMap mount with no exec bit. person-boot.sh, not boot.sh: the
        // node-wide jobs stay the adopted pod's (decision 3).
        command:         ['/bin/sh', `${ PERSON_POD_MOUNTS.seed }/person-boot.sh`],
        securityContext: { privileged: false, allowPrivilegeEscalation: false },
        env:             [
          { name: 'NODE_IP', valueFrom: { fieldRef: { fieldPath: 'status.hostIP' } } },
          { name: 'RANCHER_URL', value: 'https://$(NODE_IP)' },
          // The CLI is the shared copy, read-only here: an update is share-tools.sh's, in the adopted pod.
          { name: 'DISABLE_AUTOUPDATER', value: '1' },
          // Where that copy is, so terminal-tools.sh never installs one into the home (person-boot.sh links it).
          { name: 'TOOLS_SHARED', value: PERSON_POD_MOUNTS.tools },
        ],
        volumeMounts: [
          { name: 'seed', mountPath: PERSON_POD_MOUNTS.seed },
          { name: 'home', mountPath: PERSON_POD_MOUNTS.home },
          { name: 'tools', mountPath: PERSON_POD_MOUNTS.tools, readOnly: true },
        ],
        // Ready once agents-api answers (N=44: the pod ran 30 s before it did, and the drawer showed no "Starting").
        // `/served` is the one route it answers without its token. The adopted pod's template is agent.ts's (M10).
        readinessProbe: {
          httpGet: { path: '/served', port: PERSON_POD_PORT }, periodSeconds: 2, timeoutSeconds: 2, failureThreshold: 3,
        },
      }],
      volumes: [
        { name: 'seed', configMap: { name: PERSON_POD_SEED } },
        // Made with the person's record (person-record.mjs personEnsure), so a pod never makes it.
        { name: 'home', hostPath: { path: `${ nodeRoot }/users/${ userId }`, type: 'Directory' } },
        // One folder for everyone, which share-tools.sh fills: until it has, the links in a home point at nothing.
        { name: 'tools', hostPath: { path: `${ nodeRoot }/tools`, type: 'DirectoryOrCreate' } },
      ],
    },
  };
  // The hash is of everything but the trees: a tree added waits for a restart, and one only removed waits for a start.
  const body = personPodHash(JSON.stringify(template));
  const { names, volumes, mounts } = personPodTrees(trees, treesRoot);

  template.spec.volumes.push(...volumes);
  template.spec.containers[0].volumeMounts.push(...mounts);

  return {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   {
      namespace,
      name:        PERSON_POD_NAME,
      labels:      { ...labels, ...PERSON_POD_MANAGED },
      annotations: { [PERSON_POD_ANNOTATIONS.template]: body, [PERSON_POD_ANNOTATIONS.trees]: names.join(',') },
    },
    spec: {
      replicas,
      selector: { matchLabels: { app: PERSON_POD_NAME } },
      // Recreate: the home is a hostPath, and two pods would be two tmux servers writing one set of conversations.
      strategy: { type: 'Recreate' },
      template,
    },
  };
}

/** The seed's copy: `source` is `dev-agents/agent`'s ConfigMap. Its hash says when the lease holder copies it again. */
export function personPodSeed(namespace, source) {
  const data = Object.fromEntries(Object.entries(source?.data || {}).sort(([a], [b]) => a.localeCompare(b)));

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace, name: PERSON_POD_SEED, labels: { ...PERSON_POD_MANAGED }, annotations: { [PERSON_POD_ANNOTATIONS.seed]: personPodHash(JSON.stringify(data)) },
    },
    data,
  };
}

/**
 * Everything a new pod is made of, `{ namespace, objects }`, each object `{ key, collection, name, body }` with the
 * Deployment last: its pod mounts the seed and runs as the account. Null for someone personPodNamespace has none for.
 */
export function personPodObjects({
  person, nodeRoot, treesRoot, trees = [], seed = null,
}) {
  const namespace = personPodNamespace(person);

  if (!namespace) {
    return null;
  }
  const userId = String(person.userId);
  const core = `/api/v1/namespaces/${ namespace }`;
  const rbac = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }`;
  const meta = (name) => ({ namespace, name, labels: { ...PERSON_POD_MANAGED } });
  const objects = [
    { key: 'account', collection: `${ core }/serviceaccounts`, body: { apiVersion: 'v1', kind: 'ServiceAccount', metadata: meta(PERSON_POD_NAME) } },
    {
      key: 'role', collection: `${ rbac }/roles`, body: {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind:       'Role',
        metadata:   meta(PERSON_POD_NAME),
        // By name, and only these: the person's agent credential and store, the login the sync keeps (2.6), and their
        // machines' keys and passwords.
        rules:      [
          { apiGroups: [''], resources: ['secrets'], resourceNames: [AGENT_PLACES_NAMES.credential, PERSON_ID_STORE_SECRET], verbs: ['get'] },
          { apiGroups: [''], resources: ['secrets'], resourceNames: [AGENT_PLACES_NAMES.login, PERSON_POD_MACHINES_SECRET], verbs: ['get', 'patch'] },
        ],
      },
    },
    {
      key: 'binding', collection: `${ rbac }/rolebindings`, body: {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind:       'RoleBinding',
        metadata:   meta(PERSON_POD_NAME),
        roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_POD_NAME },
        subjects:   [{ kind: 'ServiceAccount', name: PERSON_POD_NAME, namespace }],
      },
    },
    // Empty, so the sync's first push is a `patch` the Role allows rather than a `create` it does not; and so the first
    // machine's key, for the same reason.
    {
      key: 'login', collection: `${ core }/secrets`, body: {
        apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: meta(AGENT_PLACES_NAMES.login), data: {},
      },
    },
    {
      key: 'machines', collection: `${ core }/secrets`, body: {
        apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: meta(PERSON_POD_MACHINES_SECRET), data: {},
      },
    },
    { key: 'seed', collection: `${ core }/configmaps`, body: personPodSeed(namespace, seed) },
    {
      key: 'service', collection: `${ core }/services`, body: {
        apiVersion: 'v1',
        kind:       'Service',
        metadata:   meta(PERSON_POD_SERVICE),
        spec:       { selector: { app: PERSON_POD_NAME }, ports: [{ name: 'http', port: PERSON_POD_PORT, targetPort: PERSON_POD_PORT, protocol: 'TCP' }] },
      },
    },
    { key: 'policy', collection: `/apis/networking.k8s.io/v1/namespaces/${ namespace }/networkpolicies`, body: networkPoliciesAgentsApi(namespace) },
    {
      key: 'deployment', collection: `/apis/apps/v1/namespaces/${ namespace }/deployments`, body: personPodDeployment({
        userId, nodeRoot, treesRoot, trees,
      }),
    },
  ];

  return { namespace, objects: objects.map((o) => ({ ...o, name: o.body.metadata.name })) };
}

/** What a Deployment's template mounts, as it says of itself: a workspace's name, or personPodOthers of one. */
const personPodMounted = (deployment) => String(deployment?.metadata?.annotations?.[PERSON_POD_ANNOTATIONS.trees] || '').split(',').filter(Boolean);

/** The trees a live Deployment's template mounts. */
export const personPodTreesOf = (deployment) => personPodMounted(deployment).map(personPodTreeOf);

/**
 * Whether a person's pod is up: one of theirs runs, though agents-api may not answer in it yet. What dev-api execs into
 * and supervises (agentPodIn's pick), so starting agents-api never waits on Ready, which waits on agents-api (N=45).
 */
export function personPodUp(pods = []) {
  return (pods || []).some((p) => p?.status?.phase === 'Running' && !p?.metadata?.deletionTimestamp);
}

/** Whether a pod's Ready condition is true; a pod that reports none yet is not. */
function personPodReady(pod) {
  return (pod?.status?.conditions || []).some((c) => c?.type === 'Ready' && c.status === 'True');
}

/**
 * Why the scheduler has not placed a pod: `{ room, message }`, the cluster's own words, or null. `room` is no node
 * having enough left, which frees by itself; a taint or a selector no node meets does not.
 */
export function personPodUnplaced(pod) {
  const refused = (pod?.status?.conditions || []).find((c) => c.type === 'PodScheduled' && c.status === 'False' && c.reason === 'Unschedulable');
  const message = String(refused?.message || '');

  return refused ? { room: startNoRoom(message), message } : null;
}

/**
 * `{ state, reason, message, since }` (plan 2.1 rev 1). `state` is `stopped`, `starting`, `restarting`, `running`,
 * `failed` or `no-room`: the scheduler found no node with room, which is a wait, not a failure, the start staying asked
 * for. `reason` is a failure's code (PERSON_POD_REASONS, `unschedulable`, `missing`, `refused`, `timeout`), `message`
 * the cluster's own words, `since` when the current start or restart began (ISO, '' unknown). From the Deployment, the
 * pods it has now and their events. A restart is `restarting` until the new pod runs, though the old one still does:
 * the rollout is not done while the Deployment has not seen its own change or has not replaced its pod.
 */
export function personPodState({
  deployment, pods = [], events = [], now = Date.now(),
}) {
  const annotations = deployment?.metadata?.annotations || {};
  const since = String(annotations[PERSON_POD_ANNOTATIONS.since] || deployment?.metadata?.creationTimestamp || '');
  const out = (state, reason = '', message = '') => ({
    state, reason, message: String(message || ''), since: state === 'stopped' ? '' : since,
  });

  if (!deployment || !Number(deployment.spec?.replicas ?? 1)) {
    return out('stopped');
  }
  const live = (pods || []).filter((p) => !p?.metadata?.deletionTimestamp);
  const status = deployment.status || {};
  const rolling = Number(status.observedGeneration || 0) < Number(deployment.metadata?.generation || 0) || Number(status.updatedReplicas || 0) < 1;
  const restart = annotations[PERSON_POD_ANNOTATIONS.began] === 'restart';

  // Running is Ready: until agents-api answers its probe, the pod is still starting (N=44).
  if (live.some((p) => p.status?.phase === 'Running' && personPodReady(p)) && !(restart && rolling)) {
    return out('running');
  }
  for (const pod of live) {
    const unplaced = personPodUnplaced(pod);

    if (unplaced) {
      return unplaced.room ? out('no-room', '', unplaced.message) : out('failed', 'unschedulable', unplaced.message);
    }
    const waiting = (pod.status?.containerStatuses || []).map((c) => c?.state?.waiting).find((w) => PERSON_POD_REASONS[w?.reason]);

    if (waiting) {
      return out('failed', PERSON_POD_REASONS[waiting.reason], `${ waiting.reason }${ waiting.message ? `: ${ waiting.message }` : '' }`);
    }
    // A volume that is not there (a `Directory` tree since deleted, the seed's copy) leaves the pod creating for ever,
    // and only its events say why.
    const mount = (events || []).find((e) => e?.reason === 'FailedMount' && e.involvedObject?.name === pod.metadata?.name);

    if (mount) {
      return out('failed', 'missing', mount.message);
    }
    if (pod.status?.phase === 'Failed') {
      return out('failed', 'crashed', pod.status.message || pod.status.reason);
    }
  }
  // Admission or Pod Security refused the pod: the ReplicaSet could not make it.
  const refused = (status.conditions || []).find((c) => c.type === 'ReplicaFailure' && c.status === 'True');

  if (refused) {
    return out('failed', 'refused', refused.message || refused.reason);
  }
  const began = Date.parse(since);

  return Number.isFinite(began) && now - began >= PERSON_POD_TIMEOUT_MS ? out('failed', 'timeout') : out(restart ? 'restarting' : 'starting');
}

/**
 * What runs in a person's pod that a restart would stop (decision 6, plan 2.1 rev 1): each conversation working or
 * asking them something, and each automation run of theirs in a live state, newest first, as `{ kind, id, title,
 * state, workspace }` (`state` `working` or `asking` for a conversation, `live` for a run). `known` is false when
 * either list could not be read: what cannot be read is something, so a listing cut off restarts and stops nothing.
 * `conversations` is the person's own pod's agents-api listing (agents-listing.mjs's rows, a title the caller adds),
 * `runs` their live runs (newAutoRun's records). An open terminal or chat is not here: it reconnects after a restart.
 */
export function personPodBusy({ conversations = null, runs = null } = {}) {
  const known = Array.isArray(conversations) && Array.isArray(runs);
  const when = (text) => Date.parse(String(text || '')) || 0;
  const items = [
    ...(Array.isArray(conversations) ? conversations : []).filter((c) => PERSON_POD_TURNS[String(c?.state || '')]).map((c) => [when(c.at), {
      kind: 'conversation', id: String(c.id || ''), title: String(c.title || ''), state: PERSON_POD_TURNS[c.state], workspace: String(c.workspace || ''),
    }]),
    ...(Array.isArray(runs) ? runs : []).map((r) => [when(r?.startedAt), {
      kind: 'run', id: String(r?.id || ''), title: String(r?.title || r?.automation || ''), state: 'live', workspace: String(r?.workspace || r?.event?.workspace || ''),
    }]),
  ];

  return { known, items: items.sort((a, b) => b[0] - a[0]).map(([, item]) => item) };
}

/** Whether a restart has to wait: something runs, or it cannot be told. */
export function personPodHeld(busy) {
  return !busy?.known || !!busy.items?.length;
}

/**
 * Whether to stop it (decision 5): nothing a restart would stop, no terminal or chat stream open, and none of that
 * since `since` (the last moment something ran, a stream was opened or the pod started, whichever is latest) for two
 * hours. An unknown `since` stops nothing.
 */
export function personPodIdle({
  busy, streams = 0, since = 0, now = Date.now(), idleMs = PERSON_POD_IDLE_MS,
}) {
  return !personPodHeld(busy) && !streams && Number(since) > 0 && now - Number(since) >= idleMs;
}

/**
 * How a live Deployment differs from the wanted one: `body` (anything but the trees), the trees it would `add` and
 * those it mounts that are gone (`removed`), and whether a running pod should restart for it (`restarts`): a new body
 * or a new tree. A tree only removed waits for the next start, so deleting a workspace never cuts a pod off; one that
 * was taken away from its person does not (personPodActions' `lost`).
 */
export function personPodDrift(live, want) {
  const deployment = want?.objects?.find((o) => o.key === 'deployment')?.body;

  if (!live || !deployment) {
    return {
      body: false, add: [], removed: [], restarts: false, any: false,
    };
  }
  const had = personPodMounted(live);
  const wanted = personPodMounted(deployment);
  const body = live.metadata?.annotations?.[PERSON_POD_ANNOTATIONS.template] !== deployment.metadata.annotations[PERSON_POD_ANNOTATIONS.template];
  // One mounted with its owner's home, or without its own, is mounted again.
  const add = wanted.filter((entry) => !had.includes(entry)).map(personPodTreeOf);
  const removed = had.filter((entry) => !wanted.includes(entry)).map(personPodTreeOf);

  return {
    body, add, removed, restarts: body || add.length > 0, any: body || add.length > 0 || removed.length > 0,
  };
}

/**
 * What a running pod's restart waits on, for GET /me/agent (plan 2.1 rev 1): `pending` while it should restart for its
 * trees or its body, `workspaces` the trees the restart adds, `busy` what holds it.
 */
export function personPodRestart({ live, want, busy }) {
  const drift = personPodDrift(live, want);
  const pending = drift.restarts && Number(live?.spec?.replicas ?? 1) > 0;

  return { pending, workspaces: pending ? drift.add : [], busy: pending ? busy?.items || [] : [] };
}

/** A Role's rules as text to compare, whatever order the apiserver gives each rule's fields in. */
export function personPodRules(rules) {
  return JSON.stringify((Array.isArray(rules) ? rules : []).map((r) => ['apiGroups', 'resources', 'resourceNames', 'verbs'].map((k) => r?.[k] || [])));
}

/**
 * What to send for `person`'s pod, `[{ method, path, body, why }]`, in order. `want` is personPodObjects' answer;
 * `have` is `{ exists, deployment, seed, role }`: the keys of the objects that are there, the live Deployment (or null),
 * the live seed copy (or null) and the live Role (or null, when it was not read). `start` scales it to 1, making what
 * is missing (POST /me/agent/start); without it a person who never started one is left alone. `busy` is personPodBusy's answer, `idle` personPodIdle's, `restart` the
 * person's word to restart though something runs (POST /me/agent/restart), `state` personPodState's, `at` the time
 * now as ISO, `lost` the trees it mounts that the person may not work in any more (projectMembersLost).
 *
 * The template is the person's trees as they are now whenever no pod is running: at every start from 0, and on a
 * stop. A running pod gets a new tree or body once nothing in it runs, or on the person's word (decision 6), and a
 * pod that failed for a missing volume (a stale tree) gets its trees at once. So does one with a `lost` tree, whatever
 * runs in it: until it restarts, it writes in somebody else's work. A start or a restart writes when it began.
 */
export function personPodActions({
  person, want, have, start = false, restart = false, busy = null, idle = false, state = null, at = new Date().toISOString(), version = '', lost = [],
}) {
  const namespace = personPodNamespace(person);

  if (!namespace || want?.namespace !== namespace || (!have?.deployment && !start && !restart)) {
    return [];
  }
  const actions = [];
  const exists = new Set(have.exists || []);
  const deploymentOf = want.objects.find((o) => o.key === 'deployment');
  const seedOf = want.objects.find((o) => o.key === 'seed');

  for (const o of want.objects) {
    if (o.key !== 'deployment' && !exists.has(o.key)) {
      actions.push({
        method: 'POST', path: o.collection, body: o.body, why: `make ${ o.body.kind } ${ o.name }`,
      });
    }
  }
  // A Role an older dev-api made is put right: a rule added since (the machines' Secret) is otherwise never granted.
  const roleOf = want.objects.find((o) => o.key === 'role');

  if (exists.has('role') && have.role && personPodRules(have.role.rules) !== personPodRules(roleOf.body.rules)) {
    actions.push({
      method: 'PUT', path: `${ roleOf.collection }/${ roleOf.name }`, body: { ...roleOf.body, metadata: { ...roleOf.body.metadata, resourceVersion: have.role.metadata.resourceVersion } }, why: 'put its Role right',
    });
  }
  // A ConfigMap volume follows its source without a restart.
  const seedHash = seedOf.body.metadata.annotations[PERSON_POD_ANNOTATIONS.seed];

  if (exists.has('seed') && have.seed?.metadata?.annotations?.[PERSON_POD_ANNOTATIONS.seed] !== seedHash) {
    actions.push({
      method: 'PUT', path: `${ seedOf.collection }/${ seedOf.name }`, body: { ...seedOf.body, metadata: { ...seedOf.body.metadata, resourceVersion: have.seed?.metadata?.resourceVersion } }, why: 'copy the seed again',
    });
  }
  const live = have.deployment;
  const began = (kind) => ({ [PERSON_POD_ANNOTATIONS.since]: at, [PERSON_POD_ANNOTATIONS.began]: kind });

  if (!live) {
    const body = deploymentOf.body;

    actions.push({
      method: 'POST', path: deploymentOf.collection, body: { ...body, metadata: { ...body.metadata, annotations: { ...body.metadata.annotations, ...began('start'), ...(version ? { [PERSON_POD_ANNOTATIONS.version]: String(version) } : {}) } }, spec: { ...body.spec, replicas: 1 } }, why: 'make and start the pod',
    });

    return actions;
  }
  const running = Number(live.spec?.replicas ?? 1) > 0;
  const replicas = (start || restart) && !running ? 1 : running && !start && !restart && idle && !personPodHeld(busy) ? 0 : null;
  const drift = personPodDrift(live, want);
  const missing = state?.state === 'failed' && state.reason === 'missing';
  const apply = drift.any && (!running || replicas === 0 || restart || missing || lost.length > 0 || (drift.restarts && !personPodHeld(busy)));
  const patch = {};

  if (apply) {
    patch.metadata = { annotations: { ...deploymentOf.body.metadata.annotations, ...(running && replicas !== 0 ? began('restart') : {}) } };
    patch.spec = { template: deploymentOf.body.spec.template };
  }
  if (replicas !== null) {
    patch.spec = { ...patch.spec, replicas };
  }
  if (replicas === 1) {
    patch.metadata = { annotations: { ...patch.metadata?.annotations, ...began('start') } };
  }
  if (patch.spec) {
    actions.push({
      method: 'PATCH', path: `${ deploymentOf.collection }/${ deploymentOf.name }`, body: patch, why: [replicas === 1 ? 'start' : replicas === 0 ? 'stop, idle' : '', apply ? `apply its trees${ lost.length ? `, without ${ lost.join(', ') }, which they may not work in any more` : '' }` : ''].filter(Boolean).join(', '),
    });
  }

  return actions;
}

/**
 * The conversations waiting for a restart (plan 2.1 rev 1, design review 7.3), as kept in the person's namespace so a
 * dev-api restart keeps them: `[{ id, workspace, message, at }]`, oldest first.
 */
export function personPodWaitingParse(configMap) {
  let list;

  try {
    list = JSON.parse(String(configMap?.data?.['waiting.json'] || '[]'));
  } catch {
    list = [];
  }

  return (Array.isArray(list) ? list : []).filter((w) => w?.id && w.workspace).map((w) => ({
    id: String(w.id), workspace: String(w.workspace), message: String(w.message || ''), at: String(w.at || ''),
  }));
}

/** The ConfigMap that keeps them; `resourceVersion` the one read, so two writers cannot both win. */
export function personPodWaitingBody(namespace, list, resourceVersion = '') {
  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace, name: PERSON_POD_WAITING, labels: { ...PERSON_POD_MANAGED }, ...(resourceVersion ? { resourceVersion } : {}),
    },
    data: { 'waiting.json': JSON.stringify(list) },
  };
}

/** One more: a conversation already waiting keeps its first message. */
export function personPodWaitingAdd(list, entry) {
  return list.some((w) => w.id === entry.id) ? list : [...list, {
    id: String(entry.id), workspace: String(entry.workspace), message: String(entry.message || ''), at: String(entry.at || ''),
  }];
}

/** Closing its tab drops it, and so does its start. */
export function personPodWaitingDrop(list, id) {
  return list.filter((w) => w.id !== id);
}

/** Whether a conversation in `workspace` waits: the pod's template does not mount it yet. */
export function personPodWaits(live, workspace) {
  return !personPodTreesOf(live).includes(String(workspace || ''));
}

/** Those to start now: each whose workspace the pod mounts, once the pod is running, and none before. */
export function personPodWaitingDue(list, { live, state }) {
  return state?.state === 'running' ? list.filter((w) => !personPodWaits(live, w.workspace)) : [];
}

/**
 * What an agent's pod may do in a workspace's namespace it runs commands in: all that `kubectl exec` and `kubectl get` on
 * a Deployment ask, as `bin/dev-shell` and `bin/e2e-shell` run them (P3.8). One Role for the owner's and the collaborators'.
 */
export function personPodExecRole(namespace) {
  return {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'Role',
    metadata:   { namespace, name: PERSON_POD_EXEC, labels: { ...PERSON_POD_MANAGED } },
    rules:      [
      { apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] },
      { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list'] },
      { apiGroups: [''], resources: ['pods/exec'], verbs: ['create'] },
    ],
  };
}

/** Its binding to `userId`'s pod account, `dev-agent-exec-<id>`; null for someone who is not a Rancher user. */
export function personPodExecBinding(namespace, userId) {
  const home = personIdNamespace(String(userId || ''));

  return home ? {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'RoleBinding',
    metadata:   { namespace, name: `${ PERSON_POD_EXEC }-${ userId }`, labels: { ...PERSON_POD_MANAGED } },
    roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_POD_EXEC },
    subjects:   [{ kind: 'ServiceAccount', name: PERSON_POD_NAME, namespace: home }],
  } : null;
}
