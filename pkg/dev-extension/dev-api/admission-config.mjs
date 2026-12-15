// ValidatingAdmissionPolicy builders, ConfigMap sync, and provenance helpers for S28 and S29
// (multi-user phase 5, P5.1; designs/multi-user/phase5-plan.md §2.1, reviews/phase5-plan-design.md §2.3).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `admissionConfig` or `ADMISSION_CONFIG_`.

/** ConfigMap in dev-system holding Workbench project owners and admin user ids for admission CEL. */
export const ADMISSION_CONFIG_MAP = 'workbench-admission';
/** Policy and binding name for S28 (design.md §4.5, phase5-plan-design.md §2.3). */
export const ADMISSION_CONFIG_S28_NAME = 'workbench-roles.dev.rancher.io';
/** Exact refusal sentence for S28 (phase5-plan-design.md §2.3). */
export const ADMISSION_CONFIG_S28_MESSAGE = 'This is a Workbench project, so it shares only through Workbench roles. Choose Workbench viewer or Workbench collaborator.';
/** Policy and binding name for S29 (namespace creation/labeling provenance). */
export const ADMISSION_CONFIG_S29_NAME = 'workbench-namespaces.dev.rancher.io';
/** Refusal sentence for S29. */
export const ADMISSION_CONFIG_S29_MESSAGE = 'Only Workbench can create or label Workbench namespaces.';
/** Project roles allowed when sharing a Workbench project (S28). */
export const ADMISSION_CONFIG_SHARE_ROLES = ['workbench-viewer', 'workbench-collaborator'];
/** Project roles allowed only for the project's own owner (N1.1, S28). */
export const ADMISSION_CONFIG_OWNER_ROLES = ['project-owner', 'workbench-owner'];
/** Service accounts allowed to manage Workbench namespaces and initial project owner bindings. */
export const ADMISSION_CONFIG_SYSTEM_ACTORS = [
  'system:serviceaccount:dev-system:dev-api',
  'system:serviceaccount:cattle-fleet-system:fleet-agent',
  'system:serviceaccount:cattle-fleet-local-system:fleet-agent',
];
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

/** Create or update dev-system/workbench-admission when projects or admins change. */
export async function admissionConfigSync({
  k8s, namespace = 'dev-system', projects = {}, admins = [], globalRoleBindings = null,
}) {
  let clusterAdmins = [];

  if (Array.isArray(globalRoleBindings)) {
    clusterAdmins = admissionConfigClusterAdmins(globalRoleBindings);
  } else if (globalRoleBindings !== false) {
    const grb = await k8s('/apis/management.cattle.io/v3/globalrolebindings').catch(() => null);

    clusterAdmins = admissionConfigClusterAdmins(grb?.items || []);
  }
  const body = admissionConfigMapBody({ namespace, projects, admins: [...(admins || []), ...clusterAdmins] });
  const url = `/api/v1/namespaces/${ namespace }/configmaps/${ ADMISSION_CONFIG_MAP }`;
  const held = await k8s(url).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (!held) {
    await k8s(`/api/v1/namespaces/${ namespace }/configmaps`, {
      method: 'POST',
      body:   JSON.stringify(body),
    }).catch((e) => (e?.status === 409 ? k8s(url, { method: 'PATCH', body: JSON.stringify({ data: body.data }) }) : Promise.reject(e)));

    return { wrote: true, created: true };
  }
  const heldData = held.data || {};
  const staleKeys = Object.keys(heldData).filter((k) => k.startsWith('project.') && !Object.prototype.hasOwnProperty.call(body.data, k));
  const same = !staleKeys.length && Object.entries(body.data).every(([k, v]) => heldData[k] === v);

  if (same) {
    return { wrote: false, created: false };
  }
  const patchData = { ...body.data };

  for (const k of staleKeys) {
    patchData[k] = null;
  }
  await k8s(url, { method: 'PATCH', body: JSON.stringify({ data: patchData }) });

  return { wrote: true, created: false };
}

/** Build the S28 ValidatingAdmissionPolicy and ValidatingAdmissionPolicyBinding (`workbench-roles.dev.rancher.io`). */
export function admissionConfigS28Policy({ namespace = 'dev-system' } = {}) {
  const shareRoles = ADMISSION_CONFIG_SHARE_ROLES.map((r) => `'${ r }'`).join(', ');
  const ownerRoles = ADMISSION_CONFIG_OWNER_ROLES.map((r) => `'${ r }'`).join(', ');
  const sysActors = ADMISSION_CONFIG_SYSTEM_ACTORS.map((a) => `'${ a }'`).join(', ');

  return {
    policy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicy',
      metadata:   {
        name:   ADMISSION_CONFIG_S28_NAME,
        labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-policy' },
      },
      spec: {
        failurePolicy: 'Fail',
        paramKind:     { apiVersion: 'v1', kind: 'ConfigMap' },
        matchConstraints: {
          resourceRules: [{
            apiGroups:   ['management.cattle.io'],
            apiVersions: ['v3'],
            operations:  ['CREATE', 'UPDATE'],
            resources:   ['projectroletemplatebindings'],
          }],
        },
        variables: [
          { name: 'rawPid', expression: "has(object.projectName) ? object.projectName : ''" },
          { name: 'pid', expression: "variables.rawPid.contains(':') ? variables.rawPid.split(':')[1] : variables.rawPid" },
          { name: 'projectKey', expression: "'project.' + variables.pid" },
          { name: 'isWorkbench', expression: "variables.pid != '' && has(params.data) && (variables.projectKey in params.data)" },
          { name: 'role', expression: "has(object.roleTemplateName) ? object.roleTemplateName : ''" },
          { name: 'user', expression: "has(object.userName) ? object.userName : ''" },
          { name: 'actor', expression: 'request.userInfo.username' },
          { name: 'isSystem', expression: `variables.actor in [${ sysActors }]` },
          { name: 'isOwner', expression: "variables.isWorkbench && variables.user != '' && params.data[variables.projectKey] == variables.user" },
        ],
        validations: [{
          expression: `!variables.isWorkbench || (variables.role in [${ shareRoles }]) || (variables.isOwner && (variables.role in [${ ownerRoles }])) || (variables.isSystem && variables.isOwner)`,
          message:    ADMISSION_CONFIG_S28_MESSAGE,
        }],
      },
    },
    binding: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicyBinding',
      metadata:   {
        name:   ADMISSION_CONFIG_S28_NAME,
        labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-policy' },
      },
      spec: {
        policyName:        ADMISSION_CONFIG_S28_NAME,
        validationActions: ['Deny'],
        paramRef:          {
          name:                    ADMISSION_CONFIG_MAP,
          namespace,
          parameterNotFoundAction: 'Allow',
        },
      },
    },
  };
}

/** Build the S29 ValidatingAdmissionPolicy and ValidatingAdmissionPolicyBinding (`workbench-namespaces.dev.rancher.io`). */
export function admissionConfigS29Policy({ namespace = 'dev-system' } = {}) {
  const sysActors = ADMISSION_CONFIG_SYSTEM_ACTORS.map((a) => `'${ a }'`).join(', ');

  return {
    policy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicy',
      metadata:   {
        name:   ADMISSION_CONFIG_S29_NAME,
        labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-policy' },
      },
      spec: {
        failurePolicy: 'Fail',
        paramKind:     { apiVersion: 'v1', kind: 'ConfigMap' },
        matchConstraints: {
          resourceRules: [{
            apiGroups:   [''],
            apiVersions: ['v1'],
            operations:  ['CREATE', 'UPDATE'],
            resources:   ['namespaces'],
          }],
        },
        variables: [
          { name: 'isDevName', expression: "object.metadata.name.startsWith('dev-')" },
          { name: 'hasDevLabel', expression: "has(object.metadata.labels) && object.metadata.labels.exists(k, k.startsWith('dev.rancher.io/'))" },
          { name: 'hasDevAnnotation', expression: "has(object.metadata.annotations) && object.metadata.annotations.exists(k, k.startsWith('dev.rancher.io/'))" },
          { name: 'isWorkbenchNs', expression: 'variables.isDevName || variables.hasDevLabel || variables.hasDevAnnotation' },
          { name: 'actor', expression: 'request.userInfo.username' },
          { name: 'admins', expression: "has(params.data) && 'admins' in params.data ? params.data['admins'] : '[]'" },
          { name: 'isAllowedActor', expression: `variables.actor in [${ sysActors }] || ('system:masters' in request.userInfo.groups) || variables.admins.contains('"' + variables.actor + '"')` },
        ],
        validations: [{
          expression: '!variables.isWorkbenchNs || variables.isAllowedActor',
          message:    ADMISSION_CONFIG_S29_MESSAGE,
        }],
      },
    },
    binding: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicyBinding',
      metadata:   {
        name:   ADMISSION_CONFIG_S29_NAME,
        labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-policy' },
      },
      spec: {
        policyName:        ADMISSION_CONFIG_S29_NAME,
        validationActions: ['Deny'],
        paramRef:          {
          name:                    ADMISSION_CONFIG_MAP,
          namespace,
          parameterNotFoundAction: 'Allow',
        },
      },
    },
  };
}

/** Unit-testable evaluator mirroring the exact CEL logic of S28 (`workbench-roles.dev.rancher.io`). */
export function admissionConfigEvalS28({ object, request, params }) {
  const pid = admissionConfigShortProjectId(object?.projectName);
  const data = params?.data && typeof params.data === 'object' ? params.data : {};
  const projectKey = pid ? `project.${ pid }` : '';
  const isWorkbench = !!projectKey && Object.prototype.hasOwnProperty.call(data, projectKey);

  if (!isWorkbench) {
    return { allowed: true, message: '' };
  }
  const role = String(object?.roleTemplateName || '');
  const user = String(object?.userName || '');
  const actor = String(request?.userInfo?.username || '');
  const isSystem = ADMISSION_CONFIG_SYSTEM_ACTORS.includes(actor);
  const isOwner = !!user && data[projectKey] === user;
  const allowed = ADMISSION_CONFIG_SHARE_ROLES.includes(role) ||
    (isOwner && ADMISSION_CONFIG_OWNER_ROLES.includes(role)) ||
    (isSystem && isOwner);

  return { allowed, message: allowed ? '' : ADMISSION_CONFIG_S28_MESSAGE };
}

/** Unit-testable evaluator mirroring the exact CEL logic of S29 (`workbench-namespaces.dev.rancher.io`). */
export function admissionConfigEvalS29({ object, request, params }) {
  const name = String(object?.metadata?.name || '');
  const labels = object?.metadata?.labels || {};
  const annotations = object?.metadata?.annotations || {};
  const isWorkbenchNs = name.startsWith('dev-') ||
    Object.keys(labels).some((k) => k.startsWith('dev.rancher.io/')) ||
    Object.keys(annotations).some((k) => k.startsWith('dev.rancher.io/'));

  if (!isWorkbenchNs) {
    return { allowed: true, message: '' };
  }
  const actor = String(request?.userInfo?.username || '');
  const groups = Array.isArray(request?.userInfo?.groups) ? request.userInfo.groups : [];
  const { admins } = admissionConfigParse(params);
  const allowed = ADMISSION_CONFIG_SYSTEM_ACTORS.includes(actor) ||
    groups.includes('system:masters') ||
    admins.includes(actor);

  return { allowed, message: allowed ? '' : ADMISSION_CONFIG_S29_MESSAGE };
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
  const [cm, grb] = await Promise.all([
    k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ ADMISSION_CONFIG_MAP }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e))),
    k8s('/apis/management.cattle.io/v3/globalrolebindings').catch(() => null),
  ]);
  const parsed = admissionConfigParse(cm);
  const synced = await admissionConfigSync({
    k8s,
    namespace,
    projects:           parsed.projects,
    admins:             parsed.admins,
    globalRoleBindings: grb?.items || [],
  });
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
