// The labels of the namespaces Workbench makes, which the S29 admission policy guards (ui-aggregator-install.mjs has the
// policies; multi-user phase 5, P5.1; designs/multi-user/phase5-plan.md §2.1).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `admissionConfig` or `ADMISSION_CONFIG_`.

/** Provenance label stamped on every Workbench-managed namespace (S29). */
export const ADMISSION_CONFIG_MANAGED_BY_LABEL = 'dev.rancher.io/managed-by';
export const ADMISSION_CONFIG_MANAGED_BY_VALUE = 'workbench';
export const ADMISSION_CONFIG_WORKSPACE_LABEL = 'dev.rancher.io/workspace';

/** Whether a Namespace object carries Workbench provenance for `workspace` (S29). */
export function admissionConfigNamespaceProvenance(nsObj, workspace) {
  if (!nsObj || typeof nsObj !== 'object') {
    return false;
  }
  const labels = nsObj.metadata?.labels || {};

  if (labels[ADMISSION_CONFIG_MANAGED_BY_LABEL] !== ADMISSION_CONFIG_MANAGED_BY_VALUE) {
    return false;
  }
  if (workspace && labels[ADMISSION_CONFIG_WORKSPACE_LABEL] !== String(workspace)) {
    return false;
  }

  return true;
}

/** Stamp `dev-<liveWorkspace>` with S29 Workbench provenance when its Installation exists. */
export async function admissionConfigReconcile({
  k8s, liveWorkspace = 'lte-live', instancesPath = '/apis/appsplus.io/v1alpha1/appinstances',
}) {
  let stampedLive = false;

  if (liveWorkspace) {
    const nsName = `dev-${ liveWorkspace }`;
    const [inst, nsObj] = await Promise.all([
      k8s(`${ instancesPath }/${ liveWorkspace }`).catch(() => null),
      k8s(`/api/v1/namespaces/${ nsName }`).catch(() => null),
    ]);

    if (inst && !inst.metadata?.deletionTimestamp && nsObj && !nsObj.metadata?.deletionTimestamp && !admissionConfigNamespaceProvenance(nsObj, liveWorkspace)) {
      await k8s(`/api/v1/namespaces/${ nsName }`, {
        method: 'PATCH',
        body:   JSON.stringify({
          metadata: {
            labels: {
              [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE,
              [ADMISSION_CONFIG_WORKSPACE_LABEL]:  String(liveWorkspace),
            },
          },
        }),
      });
      stampedLive = true;
    }
  }

  return { stampedLive };
}
