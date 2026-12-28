// The ConfigMap the S28 and S29 admission policies read (ui-aggregator-install.mjs has the policies), kept up to date,
// and the namespace labels S29 guards (multi-user phase 5, P5.1; designs/multi-user/phase5-plan.md §2.1).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `admissionConfig` or `ADMISSION_CONFIG_`.

/** ConfigMap in dev-system holding Workbench project owners and admin user ids for admission CEL. */
export const ADMISSION_CONFIG_MAP = 'workbench-admission';
/** Provenance label stamped on every Workbench-managed namespace (S29). */
export const ADMISSION_CONFIG_MANAGED_BY_LABEL = 'dev.rancher.io/managed-by';
export const ADMISSION_CONFIG_MANAGED_BY_VALUE = 'workbench';
export const ADMISSION_CONFIG_WORKSPACE_LABEL = 'dev.rancher.io/workspace';

/** Normalize a Rancher project id (`local:p-abc` -> `p-abc`). */
export function admissionConfigShortProjectId(projectId) {
  const text = String(projectId || '').trim();
  const idx = text.indexOf(':');

  return idx >= 0 ? text.slice(idx + 1) : text;
}

/** Build the dev-system/workbench-admission ConfigMap body from projects map and admin user ids. */
export function admissionConfigMapBody({ namespace = 'dev-system', projects = {}, admins = [] } = {}) {
  const sortedProjects = Object.fromEntries(
    Object.entries(projects || {})
      .map(([k, v]) => [admissionConfigShortProjectId(k), String(v || '').trim()])
      .filter(([k, v]) => k && v)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const sortedAdmins = [...new Set((admins || []).map((a) => String(a || '').trim()).filter(Boolean))].sort();

  const data = {
    projects: JSON.stringify(sortedProjects),
    admins:   JSON.stringify(sortedAdmins),
  };

  for (const [pid, owner] of Object.entries(sortedProjects)) {
    data[`project.${ pid }`] = owner;
  }

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   ADMISSION_CONFIG_MAP,
      labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-config' },
    },
    data,
  };
}

/** Parse `{ projects, admins }` from a workbench-admission ConfigMap. */
export function admissionConfigParse(configMap) {
  const parseJson = (raw, fallback) => {
    try {
      const v = JSON.parse(String(raw || ''));

      return v && typeof v === 'object' ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const parsedProjects = parseJson(configMap?.data?.projects, {});
  const projects = Array.isArray(parsedProjects) ? {} : { ...parsedProjects };

  for (const [k, v] of Object.entries(configMap?.data || {})) {
    if (k.startsWith('project.')) {
      const pid = admissionConfigShortProjectId(k.slice('project.'.length));
      const owner = String(v || '').trim();

      if (pid && owner && !Object.prototype.hasOwnProperty.call(projects, pid)) {
        projects[pid] = owner;
      }
    }
  }
  const admins = parseJson(configMap?.data?.admins, []);

  return {
    projects,
    admins: Array.isArray(admins) ? admins : [],
  };
}

/** Extract unique Rancher cluster admin user ids from GlobalRoleBindings (`globalRoleName === 'admin'`). */
export function admissionConfigClusterAdmins(bindings) {
  const out = [];

  for (const b of bindings || []) {
    if (b?.metadata?.deletionTimestamp || b?.globalRoleName !== 'admin') {
      continue;
    }
    const user = String(b?.userName || '').trim();

    if (user) {
      out.push(user);
    }
  }

  return [...new Set(out)].sort();
}

/**
 * Add `projects`, `admins` and Rancher's cluster admins to dev-system/workbench-admission. Added to what it holds as it is
 * written, never written over it: S28 stops guarding a project that falls out of it, and nothing would put it back.
 */
export async function admissionConfigSync({
  k8s, namespace = 'dev-system', projects = {}, admins = [], globalRoleBindings = null,
}) {
  const bindings = globalRoleBindings || (await k8s('/apis/management.cattle.io/v3/globalrolebindings').catch(() => null))?.items;
  const maps = `/api/v1/namespaces/${ namespace }/configmaps`;
  const url = `${ maps }/${ ADMISSION_CONFIG_MAP }`;

  for (let tries = 1; ; tries++) {
    const held = await k8s(url).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
    const known = admissionConfigParse(held);
    const body = admissionConfigMapBody({
      namespace,
      projects: { ...known.projects, ...projects },
      admins:   [...known.admins, ...admins, ...admissionConfigClusterAdmins(bindings)],
    });

    if (held && Object.entries(body.data).every(([k, v]) => held.data?.[k] === v)) {
      return { wrote: false, created: false };
    }
    try {
      await (held
        ? k8s(url, { method: 'PATCH', body: JSON.stringify({ metadata: { resourceVersion: held.metadata?.resourceVersion }, data: body.data }) })
        : k8s(maps, { method: 'POST', body: JSON.stringify(body) }));

      return { wrote: true, created: !held };
    } catch (e) {
      if (e?.status !== 409 || tries >= 5) {
        throw e;
      }
    }
  }
}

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

/**
 * Reconcile `dev-system/workbench-admission` with Rancher cluster admins from GlobalRoleBindings
 * (preserving existing projects and admins) and stamp `dev-<liveWorkspace>` with S29 Workbench
 * provenance when its Installation exists.
 */
export async function admissionConfigReconcile({
  k8s, namespace = 'dev-system', liveWorkspace = 'lte-live', instancesPath = '/apis/appsplus.io/v1alpha1/appinstances',
}) {
  const synced = await admissionConfigSync({ k8s, namespace });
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

  return { ...synced, stampedLive };
}
