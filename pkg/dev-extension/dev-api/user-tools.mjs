// User-defined `tool` hook rendering, impersonation, and policy helpers (Live Hooks Phase 5, LH5.1).
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs, so every top-level identifier starts
// with `userTool` or `USER_TOOL_`.
import cryptoUserTool from 'node:crypto';
import { DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT, DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT } from '../dev-settings.mjs';
import { personIdNamespace, personIdValid } from '../person-id.mjs';
import { HOOKS_VALIDATE_TOOL_NAME_RE, hooksValidateImageAllowed } from './hooks-validate.mjs';
import { PERSON_RECORD_MOUNTS, PERSON_RECORD_UID } from './person-record.mjs';
import {
  TREE_VOLUMES_ROOT, TREE_VOLUMES_STORAGE_CLASS, treeVolumesObjects, treeVolumesPodSpec,
} from './tree-volumes.mjs';

export const USER_TOOL_PREFIX = 'u-';
export const USER_TOOL_LABEL = 'dev.rancher.io/user-tool';
export const USER_TOOL_SCOPE_LABEL = 'dev.rancher.io/tool-scope';
export const USER_TOOL_OWNER_LABEL = 'dev.rancher.io/owner';
export const USER_TOOL_OWNER_UID_LABEL = 'dev.rancher.io/owner-uid';
export const USER_TOOL_PORT_ANNOTATION = 'dev.rancher.io/tool-port';
export const USER_TOOL_SCHEME_ANNOTATION = 'dev.rancher.io/tool-scheme';
export const USER_TOOL_LABEL_ANNOTATION = 'dev.rancher.io/tool-label';
export const USER_TOOL_SCRATCH_LIMIT = '10Gi';
/** A tool's `files`: the ConfigMap they are in (and its volume's name), where they are mounted, and what tells a pod of the ones it has. */
export const USER_TOOL_FILES = 'files';
export const USER_TOOL_FILES_PATH = '/files';
export const USER_TOOL_FILES_ANNOTATION = 'dev.rancher.io/tool-files';
/**
 * A personal tool's data disk (hooks-validate.mjs HOOKS_VALIDATE_TOOL_DATA_SIZE): its claim's name, where it is mounted,
 * and its folder in its person's home on the node, `users/<uid>/tool-data/<kind>`.
 */
export const USER_TOOL_DATA_CLAIM = 'data';
export const USER_TOOL_DATA_PATH = '/data';
export const USER_TOOL_DATA_DIR = 'tool-data';
/**
 * Group-writable and setgid: the folder is the tool's group's (its fsGroup), whatever uid its image runs as, because
 * Kubernetes never re-owns a node folder for fsGroup the way it does a provisioned disk.
 */
export const USER_TOOL_DATA_MODE = 0o2770;
/** How long a Start waits for the PersistentVolume a Stop deleted to go, before saying to start again. */
const USER_TOOL_DATA_GONE_TRIES = 20;
const USER_TOOL_DATA_GONE_WAIT_MS = 1000;

/** Build the Kubernetes Namespace name for a standing personal tool (`dev-u-<uid>-<kind>`, max 63 chars). */
export function userToolPersonalNamespace(ownerUid, kind) {
  const base = personIdNamespace(ownerUid);
  const k = String(kind || '').trim();

  if (!base || !k) {
    return '';
  }

  return `${ base }-${ k }`.slice(0, 63).replace(/-+$/, '');
}

/** Return true when a Namespace object is a standing personal user tool. */
export function userToolIsPersonalNamespace(ns) {
  return ns?.metadata?.labels?.[USER_TOOL_SCOPE_LABEL] === 'personal';
}

/** Return true when `kind` is a valid user-tool kind (`u-<name>`). */
export function userToolIsKind(kind) {
  const s = String(kind ?? '');

  return s.startsWith(USER_TOOL_PREFIX) && HOOKS_VALIDATE_TOOL_NAME_RE.test(s.slice(USER_TOOL_PREFIX.length));
}

/** Check whether `image` matches an allowed registry/repository prefix on a path boundary (`D4`). */
export function userToolImageAllowed(image, allowlist = DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT) {
  return hooksValidateImageAllowed(image, allowlist);
}

/**
 * Decide whether `caller` may add or start user tools under `settings` (`D3`, `T-11`).
 * When `hooksToolsEnabled` is false, nobody (including admins) may start user tools.
 * When enabled, admins and users listed in `hooksToolsUsers` are allowed.
 */
export function userToolAllowedForCaller(caller, settings = {}) {
  if (settings?.hooksToolsEnabled === false) {
    return { allowed: false, reason: 'User tools are turned off by an administrator on this Rancher.' };
  }
  if (!caller || !String(caller.userId || '').trim()) {
    return { allowed: false, reason: 'Authentication is required to use user tools.' };
  }
  if (caller.admin === true) {
    return { allowed: true, reason: '' };
  }
  const uid = String(caller.userId).trim();
  const owner = String(caller.owner || '').trim();
  const users = Array.isArray(settings?.hooksToolsUsers) ? settings.hooksToolsUsers : [];
  const granted = users.some((entry) => {
    if (typeof entry === 'string') {
      return entry === uid || (owner && entry === owner);
    }

    return entry && (entry.id === uid || (owner && entry.login === owner));
  });

  if (granted) {
    return { allowed: true, reason: '' };
  }

  return { allowed: false, reason: 'An administrator has not allowed you to add or start user tools.' };
}

/**
 * Enforce the per-person running user-tool limit (`T-8`), excluding the same `(workspace, kind)`
 * for idempotent re-starts. Refusal messages name only the caller's own running tools.
 */
export function userToolLimitCheck(callerUserId, workspace, kind, runningNamespaces = [], maxRunning = DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT.maxRunning) {
  const uid = String(callerUserId || '').trim();
  const limit = Math.max(1, Number(maxRunning) || DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT.maxRunning);
  const isPersonalTarget = !workspace || workspace === 'me';
  const own = [];

  for (const ns of runningNamespaces || []) {
    if (ns?.metadata?.deletionTimestamp) {
      continue;
    }
    const labels = ns?.metadata?.labels || {};
    const nsKind = String(labels['dev.rancher.io/tool'] || '');
    const nsScope = labels[USER_TOOL_SCOPE_LABEL] === 'personal' ? 'personal' : 'workspace';
    const nsWs = nsScope === 'personal' ? '' : String(labels['dev.rancher.io/tool-of'] || '');
    const isUserTool = labels[USER_TOOL_LABEL] === 'true' || userToolIsKind(nsKind);

    if (!isUserTool || labels[USER_TOOL_OWNER_UID_LABEL] !== uid) {
      continue;
    }
    if (nsKind === kind && ((isPersonalTarget && nsScope === 'personal') || (!isPersonalTarget && nsScope !== 'personal' && nsWs === workspace))) {
      continue;
    }
    own.push({
      workspace: nsScope === 'personal' ? 'personal' : nsWs,
      scope:     nsScope,
      kind:      nsKind,
      label:     String(ns?.metadata?.annotations?.[USER_TOOL_LABEL_ANNOTATION] || nsKind),
    });
  }
  if (own.length >= limit) {
    const names = own.map((t) => `${ t.label } (${ t.workspace })`).join(', ');

    return {
      refused: true,
      message: `You already have ${ own.length } user tool${ own.length === 1 ? '' : 's' } running (limit ${ limit }): ${ names }. Stop one before starting another.`,
      own,
    };
  }

  return { refused: false, message: '', own };
}

/** Build Kubernetes impersonation headers for `caller` (`T-2`). */
export function userToolImpersonateHeaders(caller) {
  const uid = String(caller?.userId || '').trim();

  if (!uid) {
    throw Object.assign(new Error('Impersonation requires an authenticated caller userId.'), { status: 401 });
  }

  return {
    'Impersonate-User':  uid,
    'Impersonate-Group': 'system:authenticated',
  };
}

/** Wrap a `k8s(path, init)` client to send `Impersonate-User` / `Impersonate-Group` headers (`T-2`). */
export function userToolK8sAsUser(k8s, caller) {
  const imp = userToolImpersonateHeaders(caller);

  return (reqPath, init = {}) => k8s(reqPath, {
    ...init,
    headers: {
      ...(init.headers || {}),
      ...imp,
    },
  });
}

/** Build the restricted Namespace manifest for a user tool (`T-1`, `T-3`, and `scope: personal`). */
export function userToolNamespace({
  workspace = '',
  kind,
  spec,
  owner,
  ownerUid,
  lease = null,
  appInstanceUid = '',
  scope = '',
}) {
  const personal = (scope || spec?.scope) === 'personal';
  const name = personal ? userToolPersonalNamespace(ownerUid, kind) : `dev-${ workspace }-${ kind }`;

  if (!name) {
    throw Object.assign(new Error('Personal tool requires an authenticated ownerUid and valid tool kind.'), { status: 400 });
  }
  if (!personal && !appInstanceUid) {
    throw Object.assign(new Error(`The workspace ${ workspace } has no uid yet, so a tool made now could not be owned by it.`), { status: 409 });
  }

  return {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   {
      name,
      labels: {
        'dev.rancher.io/tool':                        kind,
        ...(personal ? { [USER_TOOL_SCOPE_LABEL]: 'personal' } : { 'dev.rancher.io/tool-of': workspace, 'dev.rancher.io/workspace': workspace }),
        [USER_TOOL_OWNER_LABEL]:                      String(owner || ''),
        [USER_TOOL_OWNER_UID_LABEL]:                  String(ownerUid || ''),
        [USER_TOOL_LABEL]:                            'true',
        'app.kubernetes.io/managed-by':               'dev-api',
        'pod-security.kubernetes.io/enforce':         'restricted',
        'pod-security.kubernetes.io/enforce-version': 'latest',
      },
      annotations: {
        ...(personal ? {} : { 'dev.rancher.io/lease-expires': String(lease?.expires || ''), 'dev.rancher.io/lease-minutes': String(lease?.minutes || 90) }),
        [USER_TOOL_PORT_ANNOTATION]:   String(spec?.port || 0),
        [USER_TOOL_SCHEME_ANNOTATION]: String(spec?.scheme || 'http'),
        [USER_TOOL_LABEL_ANNOTATION]:  String(spec?.label || kind),
      },
      ...(personal ? {} : {
        ownerReferences: [{
          apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: workspace, uid: appInstanceUid, controller: false, blockOwnerDeletion: false,
        }],
      }),
    },
  };
}

/** Whether a tool spec keeps a data disk: personal, with the `data` mount and its size. */
function userToolKeepsData(spec, scope) {
  return scope === 'personal' && Array.isArray(spec?.mounts) && spec.mounts.includes('data') && !!spec?.data?.size;
}

/** The PersistentVolume name of a personal tool's data disk, `dev-tool-data-<uid>-<kind>`; '' for a bad uid or kind. */
export function userToolDataVolumeName(ownerUid, kind) {
  return personIdValid(ownerUid) && userToolIsKind(kind) ? `dev-tool-data-${ ownerUid }-${ kind }` : '';
}

/**
 * A personal tool's data folder under a users root: the node's (`<nodeRoot>/users`) for the PersistentVolume, or
 * dev-api's own mount of it for making and clearing the folder. '' for a bad uid or kind, so no path is ever built from one.
 */
export function userToolDataDir(usersRoot, ownerUid, kind) {
  const root = String(usersRoot || '').replace(/\/+$/, '');

  return root.startsWith('/') && userToolDataVolumeName(ownerUid, kind) ? `${ root }/${ ownerUid }/${ USER_TOOL_DATA_DIR }/${ kind }` : '';
}

/**
 * A personal tool's data disk, as the workspace trees are kept (tree-volumes.mjs): a static Retain PersistentVolume on a
 * folder in its person's home on the node (`usersRoot` is the node's users folder), held for the claim `data` in the
 * tool's namespace alone, and that claim, bound to it by name. No StorageClass is needed, so it works on a cluster that
 * has none. A node folder has no size: `dataSize` is the capacity both say, not a limit. Null for any other tool.
 */
export function userToolDataVolumes({
  kind, spec, ownerUid, scope = '', namespace: nsOverride = '', usersRoot,
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';

  if (!userToolKeepsData(spec, effectiveScope)) {
    return null;
  }
  const namespace = nsOverride || userToolPersonalNamespace(ownerUid, kind);
  const pvName = userToolDataVolumeName(ownerUid, kind);
  const hostPath = userToolDataDir(usersRoot, ownerUid, kind);

  if (!hostPath) {
    throw Object.assign(new Error('A personal tool\'s data disk needs its person, its kind and the node\'s users folder.'), { status: 400 });
  }
  const size = String(spec.data.size);
  const labels = {
    'dev.rancher.io/tool':          kind,
    [USER_TOOL_SCOPE_LABEL]:        'personal',
    [USER_TOOL_OWNER_UID_LABEL]:    String(ownerUid),
    [USER_TOOL_LABEL]:              'true',
    'app.kubernetes.io/managed-by': 'dev-api',
  };

  return {
    pv: {
      apiVersion: 'v1',
      kind:       'PersistentVolume',
      metadata:   { name: pvName, labels },
      spec:       {
        capacity:                      { storage: size },
        accessModes:                   ['ReadWriteOnce'],
        persistentVolumeReclaimPolicy: 'Retain',
        storageClassName:              TREE_VOLUMES_STORAGE_CLASS,
        claimRef:                      { namespace, name: USER_TOOL_DATA_CLAIM },
        hostPath:                      { path: hostPath, type: 'DirectoryOrCreate' },
      },
    },
    pvc: {
      apiVersion: 'v1',
      kind:       'PersistentVolumeClaim',
      metadata:   { name: USER_TOOL_DATA_CLAIM, namespace, labels: { app: namespace, ...labels } },
      spec:       {
        accessModes:      ['ReadWriteOnce'],
        // Named, so a cluster with a default StorageClass does not put its own on the claim, which would then never bind.
        storageClassName: TREE_VOLUMES_STORAGE_CLASS,
        volumeName:       pvName,
        resources:        { requests: { storage: size } },
      },
    },
  };
}

/**
 * Make a data folder ready for its tool: `fresh` (a Start) empties it first. It is the tool's group's and setgid
 * (USER_TOOL_DATA_MODE), in a `tool-data` folder owned as the home is. `dir` is the folder as this pod mounts it.
 */
export async function userToolDataFolder({
  fs, dir, gid, fresh = false, uid = PERSON_RECORD_UID,
}) {
  if (fresh) {
    await userToolDataClear({ fs, dir });
  }
  const parent = dir.replace(/\/[^/]+$/, '');

  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.chown(parent, uid, uid);
  await fs.promises.chmod(parent, 0o700);
  await fs.promises.chown(dir, uid, Number(gid));
  await fs.promises.chmod(dir, USER_TOOL_DATA_MODE);
}

/**
 * Remove a data folder and everything in it. The folder itself goes too: a pod still stopping holds it open, and
 * nothing it writes after that lands anywhere. Retried, because such a pod can add a file while a folder is emptied.
 */
export async function userToolDataClear({ fs, dir }) {
  if (dir) {
    await fs.promises.rm(dir, {
      recursive: true, force: true, maxRetries: 5, retryDelay: 200,
    });
  }
}

/**
 * Take a personal tool's data disk away, for Stop, an administrator's stop and deleting its hook: dev-api's
 * PersistentVolume (it goes once the stopping namespace's claim has), then the folder on the node. `usersDir` is the
 * users folder as this pod mounts it.
 */
export async function userToolDataRelease({
  k8s, fs, ownerUid, kind, usersDir = PERSON_RECORD_MOUNTS.users,
}) {
  const pvName = userToolDataVolumeName(ownerUid, kind);

  if (!pvName) {
    return;
  }
  await k8s(`/api/v1/persistentvolumes/${ pvName }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  await userToolDataClear({ fs, dir: userToolDataDir(usersDir, ownerUid, kind) });
}

/**
 * Before a Start makes the PersistentVolume again: one a Stop deleted can still be going, and one left `Released` holds
 * the old claim's uid, so a new claim would never bind to either. Deleted and waited for; a 409 when it stays.
 */
async function userToolDataVolumeGone(k8s, pvName, sleep) {
  const read = () => k8s(`/api/v1/persistentvolumes/${ pvName }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (!(await read())) {
    return;
  }
  await k8s(`/api/v1/persistentvolumes/${ pvName }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  for (let i = 0; i < USER_TOOL_DATA_GONE_TRIES; i++) {
    if (!(await read())) {
      return;
    }
    await sleep(USER_TOOL_DATA_GONE_WAIT_MS);
  }
  throw Object.assign(new Error('The disk this tool had is still being removed. Start it again in a minute.'), { status: 409 });
}

/** The ConfigMap of a tool's `files`, mounted read-only at `/files`; null when it has none. */
export function userToolFiles({ kind, spec, namespace }) {
  return Object.keys(spec?.files || {}).length ? {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   { name: USER_TOOL_FILES, namespace, labels: { app: namespace, 'dev.rancher.io/tool': kind, [USER_TOOL_LABEL]: 'true', 'app.kubernetes.io/managed-by': 'dev-api' } },
    data:       spec.files,
  } : null;
}

/** Build the restricted Deployment manifest for a user tool (`T-3`: non-root, drop ALL, RuntimeDefault, zero hostPath). */
export function userToolDeployment({
  workspace = '', kind, spec, owner, ownerUid, scope = '', namespace: nsOverride = '',
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';
  const namespace = nsOverride || (effectiveScope === 'personal' ? userToolPersonalNamespace(ownerUid, kind) : `dev-${ workspace }-${ kind }`);
  const cpu = String(spec?.resources?.cpu || '500m');
  const memory = String(spec?.resources?.memory || '512Mi');
  const mounts = Array.isArray(spec?.mounts) ? spec.mounts : [];
  const volumes = [];
  const volumeMounts = [];

  if (mounts.includes('scratch')) {
    volumes.push({ name: 'scratch', emptyDir: { sizeLimit: USER_TOOL_SCRATCH_LIMIT } });
    volumeMounts.push({ name: 'scratch', mountPath: '/scratch' });
  }
  if (effectiveScope !== 'personal' && mounts.includes('workspace')) {
    const tree = treeVolumesPodSpec(workspace, { caches: false, objects: false, store: false });

    volumes.push(...tree.volumes);
    volumeMounts.push(...tree.mounts);
  }
  const keepsData = userToolKeepsData(spec, effectiveScope);

  if (keepsData) {
    volumes.push({ name: 'data', persistentVolumeClaim: { claimName: USER_TOOL_DATA_CLAIM } });
    volumeMounts.push({ name: 'data', mountPath: USER_TOOL_DATA_PATH });
  }
  const files = userToolFiles({ kind, spec, namespace });

  if (files) {
    volumes.push({ name: USER_TOOL_FILES, configMap: { name: USER_TOOL_FILES } });
    volumeMounts.push({ name: USER_TOOL_FILES, mountPath: USER_TOOL_FILES_PATH, readOnly: true });
  }
  const env = Object.entries(spec?.env || {}).map(([name, value]) => ({ name, value: String(value) }));
  const scheme = String(spec?.scheme || 'http').toUpperCase();
  const scopeLabels = effectiveScope === 'personal'
    ? { [USER_TOOL_SCOPE_LABEL]: 'personal' }
    : { 'dev.rancher.io/tool-of': workspace };
  const container = {
    name:  'tool',
    image: String(spec?.image || ''),
    ...(Array.isArray(spec?.command) && spec.command.length ? { command: spec.command.map(String) } : {}),
    ...(Array.isArray(spec?.args) && spec.args.length ? { args: spec.args.map(String) } : {}),
    ...(env.length ? { env } : {}),
    // The end of its log is then in the pod's own state, where podTrouble reads why it keeps stopping.
    terminationMessagePolicy: 'FallbackToLogsOnError',
    resources: {
      requests: { cpu, memory },
      limits:   { cpu, memory },
    },
    securityContext: {
      runAsNonRoot:             true,
      allowPrivilegeEscalation: false,
      capabilities:             { drop: ['ALL'] },
      seccompProfile:           { type: 'RuntimeDefault' },
    },
    ...(volumeMounts.length ? { volumeMounts } : {}),
    ...(spec?.ready ? {
      readinessProbe: {
        httpGet:             { path: String(spec.ready), port: Number(spec.port), scheme },
        initialDelaySeconds: 2,
        periodSeconds:       5,
      },
    } : {}),
  };

  return {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   {
      name:   namespace,
      namespace,
      labels: {
        app:                          namespace,
        'dev.rancher.io/tool':        kind,
        ...scopeLabels,
        [USER_TOOL_OWNER_LABEL]:      String(owner || ''),
        [USER_TOOL_OWNER_UID_LABEL]:  String(ownerUid || ''),
        [USER_TOOL_LABEL]:            'true',
        'app.kubernetes.io/managed-by': 'dev-api',
      },
    },
    spec: {
      replicas: 1,
      // A ReadWriteOnce disk: the old pod goes before the new one starts, so two never hold it at once. rollingUpdate is
      // nulled because an Update is a merge patch, and a Deployment that was RollingUpdate keeps its parameters otherwise,
      // which the apiserver refuses beside Recreate.
      ...(keepsData ? { strategy: { type: 'Recreate', rollingUpdate: null } } : {}),
      selector: { matchLabels: { app: namespace } },
      template: {
        metadata: {
          labels: {
            app:                         namespace,
            'dev.rancher.io/tool':       kind,
            ...scopeLabels,
            [USER_TOOL_OWNER_LABEL]:     String(owner || ''),
            [USER_TOOL_OWNER_UID_LABEL]: String(ownerUid || ''),
            [USER_TOOL_LABEL]:           'true',
          },
          // A program reads its script as it starts, so an Update that changed only a file has to make a new pod.
          ...(files ? { annotations: { [USER_TOOL_FILES_ANNOTATION]: cryptoUserTool.createHash('sha256').update(JSON.stringify(files.data)).digest('hex').slice(0, 16) } } : {}),
        },
        spec: {
          automountServiceAccountToken: false,
          hostNetwork:                  false,
          hostPID:                      false,
          hostIPC:                      false,
          securityContext:              {
            runAsNonRoot:   true,
            seccompProfile: { type: 'RuntimeDefault' },
            // The data folder's group (userToolDataFolder): Kubernetes does not re-own a node folder for it, but it does
            // give the group to the container's user, whatever uid the image runs as, so the folder is theirs to write.
            ...(keepsData ? { fsGroup: Number(spec.data.fsGroup) } : {}),
          },
          containers: [container],
          ...(volumes.length ? { volumes } : {}),
        },
      },
    },
  };
}

/** Build the ClusterIP Service manifest for a user tool (`T-5`: never NodePort). */
export function userToolService({
  workspace = '', kind, spec, ownerUid = '', scope = '', namespace: nsOverride = '',
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';
  const namespace = nsOverride || (effectiveScope === 'personal' ? userToolPersonalNamespace(ownerUid, kind) : `dev-${ workspace }-${ kind }`);
  const port = Number(spec?.port || 80);
  const scheme = String(spec?.scheme || 'http');
  const scopeLabels = effectiveScope === 'personal'
    ? { [USER_TOOL_SCOPE_LABEL]: 'personal' }
    : { 'dev.rancher.io/tool-of': workspace };

  return {
    apiVersion: 'v1',
    kind:       'Service',
    metadata:   {
      name:   namespace,
      namespace,
      labels: {
        app:                            namespace,
        'dev.rancher.io/tool':          kind,
        ...scopeLabels,
        [USER_TOOL_LABEL]:              'true',
        'app.kubernetes.io/managed-by': 'dev-api',
      },
    },
    spec: {
      type:     'ClusterIP',
      selector: { app: namespace },
      ports:    [{
        name:       scheme,
        port,
        targetPort: port,
        protocol:   'TCP',
      }],
    },
  };
}

async function userToolUpsert(client, collectionPath, itemPath, object, method = 'PATCH') {
  try {
    return await client(collectionPath, { method: 'POST', body: JSON.stringify(object) });
  } catch (e) {
    if (e?.status !== 409) {
      throw e;
    }

    return client(itemPath, { method, body: JSON.stringify(object) });
  }
}

/**
 * Apply Namespace, optional workspace PV/PVC or personal data disk, Deployment, and ClusterIP Service for a user tool,
 * impersonating `caller` for all namespaced/project objects (`T-1`, `T-2`, `T-3`, `T-5`).
 *
 * A data disk needs `data`: `fs`, `usersRoot` (the node's users folder, for the PersistentVolume), `usersDir` (this pod's
 * mount of it) and `fresh`, true for a Start (no namespace yet) and false for an Update. A Start empties the folder
 * before anything can mount it, so it never holds what an earlier run left; an Update keeps it.
 */
export async function userToolApply({
  k8s,
  caller,
  workspace = '',
  kind,
  spec,
  owner,
  ownerUid,
  lease = null,
  appInstanceUid = '',
  scope = '',
  root = TREE_VOLUMES_ROOT,
  data = null,
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';
  const asUser = userToolK8sAsUser(k8s, caller);
  const nsObj = userToolNamespace({
    workspace, kind, spec, owner, ownerUid, lease, appInstanceUid, scope: effectiveScope,
  });
  const namespace = nsObj.metadata.name;
  const depObj = userToolDeployment({
    workspace, kind, spec, owner, ownerUid, scope: effectiveScope, namespace,
  });
  const svcObj = userToolService({
    workspace, kind, spec, ownerUid, scope: effectiveScope, namespace,
  });
  const dataObjs = userToolDataVolumes({
    kind, spec, ownerUid, scope: effectiveScope, namespace, usersRoot: data?.usersRoot,
  });

  // Before the namespace: a Start that fails here leaves nothing behind, so the next one is a Start again and empties
  // the folder, where a namespace left without its Deployment would make it an Update that keeps what is there.
  if (dataObjs) {
    if (data.fresh) {
      await userToolDataVolumeGone(k8s, dataObjs.pv.metadata.name, data.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
    }
    await userToolDataFolder({
      fs: data.fs, dir: userToolDataDir(data.usersDir || PERSON_RECORD_MOUNTS.users, ownerUid, kind), gid: spec.data.fsGroup, fresh: !!data.fresh,
    });
  }
  await userToolUpsert(asUser, '/api/v1/namespaces', `/api/v1/namespaces/${ namespace }`, nsObj);
  if (dataObjs) {
    // Cluster-scoped, so dev-api's own, as a workspace tree's is. Made once and then kept as it is: an Update that changes
    // dataSize does not change a disk already made.
    await k8s('/api/v1/persistentvolumes', { method: 'POST', body: JSON.stringify(dataObjs.pv) })
      .catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
    await asUser(`/api/v1/namespaces/${ namespace }/persistentvolumeclaims`, { method: 'POST', body: JSON.stringify(dataObjs.pvc) })
      .catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
  }

  if (effectiveScope !== 'personal' && Array.isArray(spec?.mounts) && spec.mounts.includes('workspace')) {
    const { pvs, pvcs } = treeVolumesObjects({
      workspace, namespace, root, caches: false, objects: false, store: false,
    });

    // Static PVs are cluster-scoped (created by dev-api); PVCs are created in the user's namespace as the user.
    for (const pv of pvs) {
      await k8s('/api/v1/persistentvolumes', { method: 'POST', body: JSON.stringify(pv) })
        .catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
    }
    for (const pvc of pvcs) {
      await asUser(`/api/v1/namespaces/${ namespace }/persistentvolumeclaims`, { method: 'POST', body: JSON.stringify(pvc) })
        .catch((e) => (e?.status === 409 ? null : Promise.reject(e)));
    }
  }

  const files = userToolFiles({ kind, spec, namespace });

  if (files) {
    const at = `/api/v1/namespaces/${ namespace }/configmaps`;

    // Replaced, not patched: a merge would keep a file the definition no longer has.
    await userToolUpsert(asUser, at, `${ at }/${ USER_TOOL_FILES }`, files, 'PUT');
  }
  await userToolUpsert(
    asUser,
    `/apis/apps/v1/namespaces/${ namespace }/deployments`,
    `/apis/apps/v1/namespaces/${ namespace }/deployments/${ depObj.metadata.name }`,
    depObj,
  );
  await userToolUpsert(
    asUser,
    `/api/v1/namespaces/${ namespace }/services`,
    `/api/v1/namespaces/${ namespace }/services/${ svcObj.metadata.name }`,
    svcObj,
  );

  return {
    namespace,
    nsObj,
    depObj,
    svcObj,
    dataObjs,
  };
}
