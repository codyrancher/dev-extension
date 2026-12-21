// Per-collaborator exec Deployment manager and S31 stale edit RoleBinding cleanup
// (multi-user phase 6, P6.2; designs/multi-user/phase6-plan.md §0.3(1), §2.2, §3 P6.2, S20, S31).
//
// Under `baseline` Pod Security (`runAsNonRoot: true`, `allowPrivilegeEscalation: false`), a single
// uid-1000 workspace pod cannot `setuid()` per exec. Each active collaborator gets a lightweight
// `<ws>-u-<hash>` Deployment in `dev-<ws>` with a deterministic non-1000 UID (`10000..59999`),
// `runAsGroup: 1000`, `fsGroup: 1000`, and `automountServiceAccountToken: false` mounting the
// workspace's tree PVC, so A's and B's processes stay isolated without restarting A's pod.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `collabExec` or `COLLAB_EXEC_`.
import { personIdValid } from '../person-id.mjs';
import { WORKSPACE_IMAGE_BASE, WORKSPACE_IMAGE_RELEASED } from '../workspace-image.mjs';
import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';
import { treeVolumesPodSpec } from './tree-volumes.mjs';
import { personProjectIsExcludedNamespace } from './person-project.mjs';

export const COLLAB_EXEC_KIND = 'collab-exec';
export const COLLAB_EXEC_CONTAINER = 'workspace';
export const COLLAB_EXEC_IMAGE = WORKSPACE_IMAGE_RELEASED || WORKSPACE_IMAGE_BASE;
export const COLLAB_EXEC_GID = 1000;
export const COLLAB_EXEC_FS_GROUP = 1000;
export const COLLAB_EXEC_UID_MIN = 10000;
export const COLLAB_EXEC_UID_SPAN = 50000;
export const COLLAB_EXEC_WS_SA = 'dev-workspace';
export const COLLAB_EXEC_TERMINAL_MAP = 'dev-terminal';

function collabExecIsStatus(err, code) {
  return Number(err?.status ?? err?.statusCode ?? err?.code) === code;
}

/** Deterministic 32-bit FNV-1a hash of `text` (unsigned). */
function collabExecHashInt(text) {
  let h = 2166136261;
  const str = String(text || '');

  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return h >>> 0;
}

/** Deterministic 8-char lowercase hex hash for a Rancher user id. */
export function collabExecHash(userId) {
  const uid = String(userId || '').trim();

  if (!personIdValid(uid)) {
    throw Object.assign(new Error(`"${ uid }" is not a valid Rancher user id.`), { status: 400 });
  }

  return collabExecHashInt(uid).toString(16).padStart(8, '0');
}

/** Deterministic non-1000 UID in `10000..59999` for a collaborator (`S20` two people). */
export function collabExecUid(userId) {
  const uid = String(userId || '').trim();

  if (!personIdValid(uid)) {
    throw Object.assign(new Error(`"${ uid }" is not a valid Rancher user id.`), { status: 400 });
  }

  return COLLAB_EXEC_UID_MIN + (collabExecHashInt(uid) % COLLAB_EXEC_UID_SPAN);
}

/** Deterministic Deployment name `<ws>-u-<hash>` (<= 63 chars, valid k8s DNS label). */
export function collabExecDeploymentName(workspace, userId) {
  const ws = String(workspace || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');

  if (!ws) {
    throw Object.assign(new Error('Workspace name is required for collaborator exec Deployment.'), { status: 400 });
  }
  const hash = collabExecHash(userId);
  const maxPrefix = 63 - 3 - hash.length;
  const prefix = ws.slice(0, maxPrefix).replace(/-+$/, '');

  return `${ prefix }-u-${ hash }`;
}

/**
 * Build a per-collaborator exec Deployment manifest (`<ws>-u-<hash>`) in `dev-<ws>`:
 * - deterministic non-1000 UID (`10000..59999`), `runAsGroup: 1000`, `fsGroup: 1000`
 * - `automountServiceAccountToken: false` (`S31`)
 * - `baseline` PSS compliant (`runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ['ALL']`, zero `hostPath`)
 * - mounts the workspace tree PVC (`ws-tree-<ws>`) and read-only caches/store + `/seed` terminal scripts
 */
export function collabExecDeployment({
  workspace,
  namespace = `dev-${ workspace }`,
  userId,
  owner = '',
  image = COLLAB_EXEC_IMAGE,
  replicas = 1,
}) {
  const ws = String(workspace || '').trim();
  const ns = String(namespace || `dev-${ ws }`).trim();
  const uidStr = String(userId || '').trim();
  const name = collabExecDeploymentName(ws, uidStr);
  const uid = collabExecUid(uidStr);
  const { volumes, mounts } = treeVolumesPodSpec(ws, { caches: true, objects: true, store: false });
  const labels = {
    app:                          name,
    'app.kubernetes.io/part-of':  'dev-extension',
    'app.kubernetes.io/managed-by': 'dev-api',
    'dev.rancher.io/kind':        COLLAB_EXEC_KIND,
    'dev.rancher.io/workspace':   ws,
    'dev.rancher.io/user':        uidStr,
    ...(owner ? { 'dev.rancher.io/owner': String(owner) } : {}),
  };

  return {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   {
      name,
      namespace: ns,
      labels,
    },
    spec: {
      replicas: Number(replicas) || 0,
      selector: {
        matchLabels: {
          app:                   name,
          'dev.rancher.io/kind': COLLAB_EXEC_KIND,
          'dev.rancher.io/user': uidStr,
        },
      },
      template: {
        metadata: { labels },
        spec:     {
          serviceAccountName:           COLLAB_EXEC_WS_SA,
          automountServiceAccountToken: false,
          hostNetwork:                  false,
          securityContext:              {
            runAsNonRoot:   true,
            runAsUser:      uid,
            runAsGroup:     COLLAB_EXEC_GID,
            fsGroup:        COLLAB_EXEC_FS_GROUP,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [{
            name:            COLLAB_EXEC_CONTAINER,
            image:           String(image || COLLAB_EXEC_IMAGE),
            command:         ['/bin/sh', '-c', `umask 002; ${ WORKSPACE_REAPER }`],
            workingDir:      `/workspaces/${ ws }`,
            securityContext: {
              runAsNonRoot:             true,
              runAsUser:                uid,
              runAsGroup:               COLLAB_EXEC_GID,
              allowPrivilegeEscalation: false,
              capabilities:             { drop: ['ALL'] },
            },
            env: [
              { name: 'HOME', value: '/tmp' },
              { name: 'UMASK', value: '002' },
              { name: 'DEV_ACTOR_UID', value: String(uid) },
              { name: 'DEV_ACTOR_USER', value: uidStr },
            ],
            volumeMounts: [
              ...mounts,
              { name: 'terminal', mountPath: '/seed', readOnly: true },
              { name: 'ext-api-token', mountPath: '/var/run/secrets/external-services-api', readOnly: true },
            ],
          }],
          volumes: [
            ...volumes,
            { name: 'terminal', configMap: { name: COLLAB_EXEC_TERMINAL_MAP, defaultMode: 0o755, optional: true } },
            {
              name:      'ext-api-token',
              projected: {
                sources: [{
                  serviceAccountToken: {
                    audience:          'external-services-api',
                    expirationSeconds: 3600,
                    path:              'token',
                  },
                }],
              },
            },
          ],
        },
      },
    },
  };
}

/** Read the `workspace` container image from `deploy/dev-<ws>`, falling back to `COLLAB_EXEC_IMAGE`. */
export async function collabExecWorkspaceImage(k8s, workspace, namespace = `dev-${ workspace }`) {
  const ns = String(namespace || `dev-${ workspace }`).trim();
  const dep = await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments/${ ns }`).catch(() => null);
  const containers = dep?.spec?.template?.spec?.containers || [];
  const wsContainer = containers.find((c) => c?.name === COLLAB_EXEC_CONTAINER) || containers[0];
  const img = String(wsContainer?.image || '').trim();

  return img || COLLAB_EXEC_IMAGE;
}

/** Ensure `<ws>-u-<hash>` Deployment exists in `dev-<ws>` with desired replicas (idempotent, 409-safe). */
export async function collabExecEnsure({
  k8s, workspace, namespace = `dev-${ workspace }`, userId, owner = '', image = '', replicas = 1,
}) {
  const resolvedImage = String(image || '').trim() || await collabExecWorkspaceImage(k8s, workspace, namespace);
  const body = collabExecDeployment({
    workspace, namespace, userId, owner, image: resolvedImage, replicas,
  });
  const ns = body.metadata.namespace;
  const name = body.metadata.name;
  const url = `/apis/apps/v1/namespaces/${ ns }/deployments/${ name }`;
  const existing = await k8s(url).catch((e) => (collabExecIsStatus(e, 404) ? null : Promise.reject(e)));

  if (!existing?.metadata?.name) {
    try {
      await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments`, { method: 'POST', body: JSON.stringify(body) });

      return { name, namespace: ns, uid: collabExecUid(userId), created: true };
    } catch (e) {
      if (!collabExecIsStatus(e, 409)) {
        throw e;
      }
    }
  } else {
    const curSpec = existing.spec?.template?.spec;
    const curC = curSpec?.containers?.[0];
    const hasExtToken = (curSpec?.volumes || []).some((v) => v?.name === 'ext-api-token');
    const needsTemplate = curC?.name !== COLLAB_EXEC_CONTAINER ||
      (resolvedImage && curC?.image !== resolvedImage) ||
      curSpec?.serviceAccountName !== COLLAB_EXEC_WS_SA ||
      !hasExtToken;

    if (Number(existing.spec?.replicas ?? 1) !== Number(body.spec.replicas) || needsTemplate) {
      await k8s(url, {
        method: 'PATCH',
        body:   JSON.stringify({
          spec: {
            replicas: body.spec.replicas,
            ...(needsTemplate ? { template: body.spec.template } : {}),
          },
        }),
      });
    }
  }

  return { name, namespace: ns, uid: collabExecUid(userId), created: false };
}

/** Delete `<ws>-u-<hash>` Deployment in `dev-<ws>` (404-safe). */
export async function collabExecRemove({
  k8s, workspace, namespace = `dev-${ workspace }`, userId,
}) {
  const name = collabExecDeploymentName(workspace, userId);
  const ns = String(namespace || `dev-${ workspace }`).trim();
  const deleted = await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments/${ name }`, { method: 'DELETE' })
    .then(() => true, (e) => (collabExecIsStatus(e, 404) ? false : Promise.reject(e)));

  return { name, namespace: ns, deleted };
}

/** Resolve the running pod name and Deployment name for a collaborator in `dev-<ws>` (for `POST /workspaces/:w/proofs`). */
export async function collabExecPodFor({
  k8s, workspace, namespace = `dev-${ workspace }`, userId,
}) {
  const execDeploy = collabExecDeploymentName(workspace, userId);
  const ns = String(namespace || `dev-${ workspace }`).trim();
  const uid = collabExecUid(userId);
  const selector = encodeURIComponent(`app=${ execDeploy },dev.rancher.io/kind=${ COLLAB_EXEC_KIND }`);
  const list = await k8s(`/api/v1/namespaces/${ ns }/pods?labelSelector=${ selector }`).catch(() => ({ items: [] }));
  const running = (list?.items || []).find((p) => p?.status?.phase === 'Running' && !p?.metadata?.deletionTimestamp);

  return {
    execDeploy,
    execPod: String(running?.metadata?.name || ''),
    uid,
  };
}

/**
 * S31 reconcile: delete any stale `RoleBinding/dev-workspace` pointing to `ClusterRole/edit`
 * in managed `dev-*` workspace namespaces (excluding S16 private/system namespaces).
 */
export async function collabExecReconcileStaleEditBindings({
  k8s, namespaces = [], log = () => {},
}) {
  const deleted = [];
  let checked = 0;

  for (const item of namespaces || []) {
    const ns = typeof item === 'string' ? item : String(item?.metadata?.name || '');

    if (!ns || !ns.startsWith('dev-') || personProjectIsExcludedNamespace(ns)) {
      continue;
    }
    checked += 1;
    const rbUrl = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ ns }/rolebindings/${ COLLAB_EXEC_WS_SA }`;
    const rb = await k8s(rbUrl).catch((e) => (collabExecIsStatus(e, 404) ? null : Promise.reject(e)));

    if (!rb || rb?.metadata?.deletionTimestamp) {
      continue;
    }
    if (rb.roleRef?.kind === 'ClusterRole' && rb.roleRef?.name === 'edit') {
      const ok = await k8s(rbUrl, { method: 'DELETE' })
        .then(() => true, (e) => (collabExecIsStatus(e, 404) ? false : Promise.reject(e)));

      if (ok) {
        deleted.push(`${ ns }/${ COLLAB_EXEC_WS_SA }`);
        log(`deleted stale ClusterRole/edit RoleBinding ${ ns }/${ COLLAB_EXEC_WS_SA } (S31)`);
      }
    }
  }

  return { checked, deleted };
}
