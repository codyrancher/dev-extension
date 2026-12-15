// Static PV/PVC tree volume manifests and Pod Security `baseline` helpers for workspaces
// (multi-user phase 5, P5.2; designs/multi-user/phase5-plan.md §0.3, §2.2, §3 P5.2, S15, S16).
//
// Pod Security `baseline` refuses `hostPath` in Pod specs, but permits `persistentVolumeClaim`.
// Each workspace gets static PersistentVolume + PersistentVolumeClaim pairs pointing at the exact
// existing host paths under `/var/lib/rancher/dev-workspaces/`, so zero data moves on disk (M3, S7).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `treeVolumes` or `TREE_VOLUMES_`.
import { ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE, ADMISSION_CONFIG_WORKSPACE_LABEL } from './admission-config.mjs';
import { personProjectIsExcludedNamespace, PERSON_PROJECT_ANNOTATION } from './person-project.mjs';

export const TREE_VOLUMES_ROOT = '/var/lib/rancher/dev-workspaces';
export const TREE_VOLUMES_CACHES = ['yarn', 'npm', 'cypress', 'playwright'];
export const TREE_VOLUMES_STORE_REL = '.store/git/dashboard.git';
export const TREE_VOLUMES_STORAGE_CLASS = 'workbench-tree';
export const TREE_VOLUMES_CAPACITY = '100Gi';
export const TREE_VOLUMES_PSS_LABELS = {
  'pod-security.kubernetes.io/enforce':         'baseline',
  'pod-security.kubernetes.io/enforce-version': 'latest',
};

function treeVolumesPair({
  workspace, namespace, pvcName, pvName, hostPath, accessMode,
}) {
  const labels = {
    'app.kubernetes.io/part-of': 'dev-extension',
    'dev.rancher.io/kind':       'tree-volume',
    'dev.rancher.io/workspace':  workspace,
  };

  return {
    pv: {
      apiVersion: 'v1',
      kind:       'PersistentVolume',
      metadata:   { name: pvName, labels },
      spec:       {
        capacity:                      { storage: TREE_VOLUMES_CAPACITY },
        accessModes:                   [accessMode],
        persistentVolumeReclaimPolicy: 'Retain',
        storageClassName:              TREE_VOLUMES_STORAGE_CLASS,
        claimRef:                      { namespace, name: pvcName },
        hostPath:                      { path: hostPath, type: 'DirectoryOrCreate' },
      },
    },
    pvc: {
      apiVersion: 'v1',
      kind:       'PersistentVolumeClaim',
      metadata:   { name: pvcName, namespace, labels },
      spec:       {
        accessModes:      [accessMode],
        storageClassName: TREE_VOLUMES_STORAGE_CLASS,
        volumeName:       pvName,
        resources:        { requests: { storage: TREE_VOLUMES_CAPACITY } },
      },
    },
  };
}

/**
 * Build static PV and PVC manifests for a workspace (or non-privileged tool) namespace.
 * Every PV uses `persistentVolumeReclaimPolicy: Retain` and explicit `claimRef`.
 */
export function treeVolumesObjects({
  workspace, namespace = `dev-${ workspace }`, root = TREE_VOLUMES_ROOT, caches = true, objects = true, store = true, userId = '',
}) {
  const ws = String(workspace || '').trim();
  const ns = String(namespace || '').trim();
  const base = String(root || TREE_VOLUMES_ROOT).replace(/\/+$/, '');
  const suffix = ns === `dev-${ ws }` ? ws : ns.replace(/^dev-/, '');
  const pairs = [
    treeVolumesPair({
      workspace: ws, namespace: ns, pvcName: `ws-tree-${ ws }`, pvName: `ws-tree-${ suffix }`, hostPath: `${ base }/${ ws }`, accessMode: 'ReadWriteOnce',
    }),
  ];

  if (caches) {
    for (const c of TREE_VOLUMES_CACHES) {
      pairs.push(treeVolumesPair({
        workspace: ws, namespace: ns, pvcName: `ws-cache-${ c }`, pvName: `ws-cache-${ c }-${ suffix }`, hostPath: `${ base }/.shared/${ c }`, accessMode: 'ReadWriteMany',
      }));
    }
    if (userId) {
      pairs.push(treeVolumesPair({
        workspace: ws, namespace: ns, pvcName: `ws-cache-${ userId }`, pvName: `ws-cache-${ userId }-${ suffix }`, hostPath: `${ base }/.shared/u-${ userId }`, accessMode: 'ReadWriteMany',
      }));
    }
  }
  if (objects) {
    pairs.push(treeVolumesPair({
      workspace: ws, namespace: ns, pvcName: `ws-store-objects-${ ws }`, pvName: `ws-store-objects-${ suffix }`, hostPath: `${ base }/${ TREE_VOLUMES_STORE_REL }/objects`, accessMode: 'ReadOnlyMany',
    }));
  }
  if (store) {
    pairs.push(treeVolumesPair({
      workspace: ws, namespace: ns, pvcName: `ws-store-ro-${ ws }`, pvName: `ws-store-ro-${ suffix }`, hostPath: `${ base }/${ TREE_VOLUMES_STORE_REL }`, accessMode: 'ReadOnlyMany',
    }));
  }

  return {
    pvs:  pairs.map((p) => p.pv),
    pvcs: pairs.map((p) => p.pvc),
  };
}

/**
 * Pod `volumes` and `volumeMounts` using only `persistentVolumeClaim` (zero `hostPath`),
 * compliant with `pod-security.kubernetes.io/enforce: baseline` (S15).
 */
export function treeVolumesPodSpec(workspace, { caches = true, objects = true, store = false } = {}) {
  const ws = String(workspace || '').trim();
  const volumes = [{ name: 'tree', persistentVolumeClaim: { claimName: `ws-tree-${ ws }` } }];
  const mounts = [{ name: 'tree', mountPath: `/workspaces/${ ws }` }];

  if (caches) {
    for (const c of TREE_VOLUMES_CACHES) {
      volumes.push({ name: `cache-${ c }`, persistentVolumeClaim: { claimName: `ws-cache-${ c }` } });
      mounts.push({ name: `cache-${ c }`, mountPath: `/workspaces/.shared/${ c }` });
    }
  }
  if (objects) {
    volumes.push({ name: 'store-objects', persistentVolumeClaim: { claimName: `ws-store-objects-${ ws }`, readOnly: true } });
    mounts.push({ name: 'store-objects', mountPath: `/workspaces/${ TREE_VOLUMES_STORE_REL }/objects`, readOnly: true });
  }
  if (store) {
    volumes.push({ name: 'store', persistentVolumeClaim: { claimName: `ws-store-ro-${ ws }`, readOnly: true } });
    mounts.push({ name: 'store', mountPath: `/workspaces/${ TREE_VOLUMES_STORE_REL }`, readOnly: true });
  }

  return { volumes, mounts };
}

/**
 * Metadata patch for a workspace or tool namespace: Workbench provenance (S29),
 * `pod-security.kubernetes.io/enforce: baseline` (S15), and `field.cattle.io/projectId` when
 * the namespace is not excluded by S16 (`dev-system`, `dev-agents`, `dev-u-*`, `dev-lte-live*`, `dev-*-rancher`).
 */
export function treeVolumesNamespacePatch({
  workspace, namespace = `dev-${ workspace }`, projectId = '', baseline = true,
}) {
  const excluded = personProjectIsExcludedNamespace(namespace);
  const labels = {
    [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE,
    [ADMISSION_CONFIG_WORKSPACE_LABEL]:  String(workspace || ''),
    ...(baseline && !excluded ? TREE_VOLUMES_PSS_LABELS : {}),
  };
  const annotations = projectId && !excluded ? { [PERSON_PROJECT_ANNOTATION]: String(projectId) } : {};

  return {
    metadata: {
      labels,
      ...(Object.keys(annotations).length ? { annotations } : {}),
    },
  };
}

/** Create static PVs then PVCs for a workspace namespace (idempotent, 409-safe). */
export async function treeVolumesEnsure({
  k8s, workspace, namespace = `dev-${ workspace }`, root = TREE_VOLUMES_ROOT, caches = true, objects = true, store = true, userId = '',
}) {
  const { pvs, pvcs } = treeVolumesObjects({
    workspace, namespace, root, caches, objects, store, userId,
  });
  const created = { pvs: [], pvcs: [] };

  for (const pv of pvs) {
    const ok = await k8s('/api/v1/persistentvolumes', { method: 'POST', body: JSON.stringify(pv) })
      .then(() => true, (e) => (e?.status === 409 ? false : Promise.reject(e)));

    if (ok) {
      created.pvs.push(pv.metadata.name);
    } else {
      // A recreated workspace (or PVC) hits an existing Retain PV stuck in `Released` with the old PVC's uid.
      // Clearing uid + resourceVersion on spec.claimRef lets Kubernetes immediately rebind it to the new PVC.
      const existing = await k8s(`/api/v1/persistentvolumes/${ pv.metadata.name }`).catch(() => null);

      if (existing?.status?.phase === 'Released') {
        await k8s(`/api/v1/persistentvolumes/${ pv.metadata.name }`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body:    JSON.stringify({
            spec: {
              claimRef: {
                namespace:       pv.spec.claimRef.namespace,
                name:            pv.spec.claimRef.name,
                uid:             null,
                resourceVersion: null,
              },
            },
          }),
        }).catch(() => null);
      }
    }
  }
  for (const pvc of pvcs) {
    const ok = await k8s(`/api/v1/namespaces/${ namespace }/persistentvolumeclaims`, { method: 'POST', body: JSON.stringify(pvc) })
      .then(() => true, (e) => (e?.status === 409 ? false : Promise.reject(e)));

    if (ok) {
      created.pvcs.push(pvc.metadata.name);
    }
  }

  return created;
}

/** Delete PVCs first, then PVs for a workspace namespace (404-safe, avoids stuck Terminating PVs). */
export async function treeVolumesDelete({
  k8s, workspace, namespace = `dev-${ workspace }`, root = TREE_VOLUMES_ROOT, caches = true, objects = true, store = true, userId = '',
}) {
  const { pvs, pvcs } = treeVolumesObjects({
    workspace, namespace, root, caches, objects, store, userId,
  });
  const deleted = { pvcs: [], pvs: [] };

  for (const pvc of pvcs) {
    const ok = await k8s(`/api/v1/namespaces/${ namespace }/persistentvolumeclaims/${ pvc.metadata.name }`, { method: 'DELETE' })
      .then(() => true, (e) => (e?.status === 404 ? false : Promise.reject(e)));

    if (ok) {
      deleted.pvcs.push(pvc.metadata.name);
    }
  }
  for (const pv of pvs) {
    const ok = await k8s(`/api/v1/persistentvolumes/${ pv.metadata.name }`, { method: 'DELETE' })
      .then(() => true, (e) => (e?.status === 404 ? false : Promise.reject(e)));

    if (ok) {
      deleted.pvs.push(pv.metadata.name);
    }
  }

  return deleted;
}
