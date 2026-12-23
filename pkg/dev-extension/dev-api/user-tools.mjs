// User-defined `tool` hook rendering, impersonation, and policy helpers (Live Hooks Phase 5, LH5.1).
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs, so every top-level identifier starts
// with `userTool` or `USER_TOOL_`.
import { DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT, DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT } from '../dev-settings.mjs';
import { personIdNamespace } from '../person-id.mjs';
import { HOOKS_VALIDATE_TOOL_NAME_RE, hooksValidateImageAllowed } from './hooks-validate.mjs';
import { TREE_VOLUMES_ROOT, treeVolumesObjects, treeVolumesPodSpec } from './tree-volumes.mjs';

export const USER_TOOL_PREFIX = 'u-';
export const USER_TOOL_LABEL = 'dev.rancher.io/user-tool';
export const USER_TOOL_SCOPE_LABEL = 'dev.rancher.io/tool-scope';
export const USER_TOOL_OWNER_LABEL = 'dev.rancher.io/owner';
export const USER_TOOL_OWNER_UID_LABEL = 'dev.rancher.io/owner-uid';
export const USER_TOOL_PORT_ANNOTATION = 'dev.rancher.io/tool-port';
export const USER_TOOL_SCHEME_ANNOTATION = 'dev.rancher.io/tool-scheme';
export const USER_TOOL_LABEL_ANNOTATION = 'dev.rancher.io/tool-label';
export const USER_TOOL_SCRATCH_LIMIT = '10Gi';
/** A personal tool's data disk (hooks-validate.mjs HOOKS_VALIDATE_TOOL_DATA_SIZE): its claim's name and where it is mounted. */
export const USER_TOOL_DATA_CLAIM = 'data';
export const USER_TOOL_DATA_PATH = '/data';
const USER_TOOL_DEFAULT_CLASS_ANNOTATIONS = ['storageclass.kubernetes.io/is-default-class', 'storageclass.beta.kubernetes.io/is-default-class'];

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

function userToolShortProjectId(projectId) {
  const s = String(projectId || '').trim();

  if (!s) {
    return '';
  }

  return s.includes(':') ? s.split(':').pop() : s;
}

/** Build the restricted Namespace manifest for a user tool (`T-1`, `T-3`, and `scope: personal`). */
export function userToolNamespace({
  workspace = '',
  kind,
  spec,
  owner,
  ownerUid,
  projectId = '',
  lease = null,
  appInstanceUid = '',
  scope = '',
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';
  const rawProjectId = String(projectId || '').trim();
  const fullProjectId = rawProjectId ? (rawProjectId.includes(':') ? rawProjectId : `local:${ rawProjectId }`) : '';
  const shortProjectId = userToolShortProjectId(fullProjectId);

  if (effectiveScope === 'personal') {
    const name = userToolPersonalNamespace(ownerUid, kind);

    if (!name) {
      throw Object.assign(new Error('Personal tool requires an authenticated ownerUid and valid tool kind.'), { status: 400 });
    }

    return {
      apiVersion: 'v1',
      kind:       'Namespace',
      metadata:   {
        name,
        labels: {
          'dev.rancher.io/tool':                        kind,
          [USER_TOOL_SCOPE_LABEL]:                      'personal',
          [USER_TOOL_OWNER_LABEL]:                      String(owner || ''),
          [USER_TOOL_OWNER_UID_LABEL]:                  String(ownerUid || ''),
          [USER_TOOL_LABEL]:                            'true',
          'app.kubernetes.io/managed-by':               'dev-api',
          'pod-security.kubernetes.io/enforce':         'restricted',
          'pod-security.kubernetes.io/enforce-version': 'latest',
          ...(shortProjectId ? { 'field.cattle.io/projectId': shortProjectId } : {}),
        },
        annotations: {
          ...(fullProjectId ? { 'field.cattle.io/projectId': fullProjectId } : {}),
          [USER_TOOL_PORT_ANNOTATION]:   String(spec?.port || 0),
          [USER_TOOL_SCHEME_ANNOTATION]: String(spec?.scheme || 'http'),
          [USER_TOOL_LABEL_ANNOTATION]:  String(spec?.label || kind),
        },
      },
    };
  }
  if (!appInstanceUid) {
    throw Object.assign(new Error(`The workspace ${ workspace } has no uid yet, so a tool made now could not be owned by it.`), { status: 409 });
  }
  const name = `dev-${ workspace }-${ kind }`;

  return {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   {
      name,
      labels: {
        'dev.rancher.io/tool':                        kind,
        'dev.rancher.io/tool-of':                     workspace,
        'dev.rancher.io/workspace':                   workspace,
        [USER_TOOL_OWNER_LABEL]:                      String(owner || ''),
        [USER_TOOL_OWNER_UID_LABEL]:                  String(ownerUid || ''),
        [USER_TOOL_LABEL]:                            'true',
        'app.kubernetes.io/managed-by':               'dev-api',
        'pod-security.kubernetes.io/enforce':         'restricted',
        'pod-security.kubernetes.io/enforce-version': 'latest',
        ...(shortProjectId ? { 'field.cattle.io/projectId': shortProjectId } : {}),
      },
      annotations: {
        ...(fullProjectId ? { 'field.cattle.io/projectId': fullProjectId } : {}),
        'dev.rancher.io/lease-expires': String(lease?.expires || ''),
        'dev.rancher.io/lease-minutes': String(lease?.minutes || 90),
        [USER_TOOL_PORT_ANNOTATION]:    String(spec?.port || 0),
        [USER_TOOL_SCHEME_ANNOTATION]:  String(spec?.scheme || 'http'),
        [USER_TOOL_LABEL_ANNOTATION]:   String(spec?.label || kind),
      },
      ownerReferences: [{
        apiVersion:         'appsplus.io/v1alpha1',
        kind:               'AppInstance',
        name:               workspace,
        uid:                appInstanceUid,
        controller:         false,
        blockOwnerDeletion: false,
      }],
    },
  };
}

/** The cluster's default StorageClass from a StorageClass list, or '' when none is marked as the default. */
export function userToolDefaultStorageClass(list) {
  const marked = (list?.items || []).filter((sc) => USER_TOOL_DEFAULT_CLASS_ANNOTATIONS.some((a) => sc?.metadata?.annotations?.[a] === 'true'));

  return String(marked[0]?.metadata?.name || '');
}

/** Whether a tool spec keeps a data disk: personal, with the `data` mount and its size. */
function userToolKeepsData(spec, scope) {
  return scope === 'personal' && Array.isArray(spec?.mounts) && spec.mounts.includes('data') && !!spec?.data?.size;
}

/**
 * A personal tool's data disk: one ReadWriteOnce claim on the default StorageClass (no class named) in the tool's own
 * namespace, so it goes with the namespace, when the tool is stopped or its hook deleted. Null for any other tool.
 */
export function userToolDataClaim({
  kind, spec, ownerUid, scope = '', namespace: nsOverride = '',
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';

  if (!userToolKeepsData(spec, effectiveScope)) {
    return null;
  }
  const namespace = nsOverride || userToolPersonalNamespace(ownerUid, kind);

  return {
    apiVersion: 'v1',
    kind:       'PersistentVolumeClaim',
    metadata:   {
      name:   USER_TOOL_DATA_CLAIM,
      namespace,
      labels: {
        app:                            namespace,
        'dev.rancher.io/tool':          kind,
        [USER_TOOL_SCOPE_LABEL]:        'personal',
        [USER_TOOL_LABEL]:              'true',
        'app.kubernetes.io/managed-by': 'dev-api',
      },
    },
    spec: {
      accessModes: ['ReadWriteOnce'],
      resources:   { requests: { storage: String(spec.data.size) } },
    },
  };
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
        },
        spec: {
          automountServiceAccountToken: false,
          hostNetwork:                  false,
          hostPID:                      false,
          hostIPC:                      false,
          securityContext:              {
            runAsNonRoot:   true,
            seccompProfile: { type: 'RuntimeDefault' },
            // The disk's group, which the container's user is given too; its files are only re-owned when the top is not.
            ...(keepsData ? { fsGroup: Number(spec.data.fsGroup), fsGroupChangePolicy: 'OnRootMismatch' } : {}),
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

async function userToolUpsert(client, collectionPath, itemPath, object) {
  try {
    return await client(collectionPath, { method: 'POST', body: JSON.stringify(object) });
  } catch (e) {
    if (e?.status !== 409) {
      throw e;
    }

    return client(itemPath, { method: 'PATCH', body: JSON.stringify(object) });
  }
}

/**
 * Apply Namespace, optional workspace PV/PVC or personal data claim, Deployment, and ClusterIP Service for a user tool,
 * impersonating `caller` for all namespaced/project objects (`T-1`, `T-2`, `T-3`, `T-5`).
 */
export async function userToolApply({
  k8s,
  caller,
  workspace = '',
  kind,
  spec,
  owner,
  ownerUid,
  projectId = '',
  lease = null,
  appInstanceUid = '',
  scope = '',
  root = TREE_VOLUMES_ROOT,
}) {
  const effectiveScope = (scope || spec?.scope) === 'personal' ? 'personal' : 'workspace';
  const asUser = userToolK8sAsUser(k8s, caller);
  const nsObj = userToolNamespace({
    workspace, kind, spec, owner, ownerUid, projectId, lease, appInstanceUid, scope: effectiveScope,
  });
  const namespace = nsObj.metadata.name;
  const depObj = userToolDeployment({
    workspace, kind, spec, owner, ownerUid, scope: effectiveScope, namespace,
  });
  const svcObj = userToolService({
    workspace, kind, spec, ownerUid, scope: effectiveScope, namespace,
  });
  const dataObj = userToolDataClaim({
    kind, spec, ownerUid, scope: effectiveScope, namespace,
  });

  await userToolUpsert(asUser, '/api/v1/namespaces', `/api/v1/namespaces/${ namespace }`, nsObj);
  if (dataObj) {
    // Made once and then kept as it is: an Update that changes dataSize does not resize a disk already made.
    await asUser(`/api/v1/namespaces/${ namespace }/persistentvolumeclaims`, { method: 'POST', body: JSON.stringify(dataObj) })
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
    dataObj,
  };
}
