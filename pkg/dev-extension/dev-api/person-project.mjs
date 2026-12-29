// Per-person Rancher project creation without creator RBAC, and S16 private-namespace exclusion
// (multi-user phase 5, P5.2; designs/multi-user/phase5-plan.md §0.3, §2.2, §3 P5.2).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `personProject` or `PERSON_PROJECT_`.
import { personIdValid, personIdNamespace, PERSON_ID_NAMESPACE_PREFIX } from '../person-id.mjs';

export const PERSON_PROJECT_CLUSTER = 'local';
export const PERSON_PROJECT_KIND = 'person-project';
export const PERSON_PROJECT_ANNOTATION = 'field.cattle.io/projectId';
export const PERSON_PROJECT_CREATOR_RBAC = 'authz.management.cattle.io/creator-role-bindings';
export const PERSON_PROJECT_OWNER_ROLES = ['workbench-owner'];
/** On a project's own namespace: whose it is, by which the S28 policy knows a Workbench project (WORKBENCH_PROJECT_OWNER). */
export const PERSON_PROJECT_OWNER_LABEL = 'dev.rancher.io/project-owner';
export const PERSON_PROJECT_POLL_TIMEOUT_MS = 15_000;
export const PERSON_PROJECT_POLL_INTERVAL_MS = 500;
/** The role Rancher itself gives a project's maker, by the name it always has: one given by hand has another. */
const PERSON_PROJECT_MAKER = 'creator-project-owner';

function personProjectIsStatus(e, status) {
  return Number(e?.status ?? e?.statusCode ?? e?.code) === status;
}

/** Namespace where a Rancher Project's PRTBs live (`status.backingNamespace` on v2.9+, else `metadata.name`). */
export function personProjectBackingNamespace(project) {
  return String(project?.status?.backingNamespace || project?.metadata?.name || '').trim();
}

/** Display name for a person's Rancher project (`Workbench: <display name>`). */
export function personProjectDisplayName(displayName, userId) {
  const name = String(displayName || '').trim() || String(userId || '').trim();

  return `Workbench: ${ name }`;
}

/**
 * Namespaces that must NEVER be placed inside a Rancher project (S16):
 * `dev-system`, `dev-agents`, `dev-u-*`, `dev-lte-live`, `dev-lte-live-*`, and `dev-*-rancher`.
 */
export function personProjectIsExcludedNamespace(namespace) {
  const ns = String(namespace || '').trim();

  if (!ns) {
    return true;
  }
  if (ns === 'dev-system' || ns === 'dev-agents' || ns === 'dev-lte-live') {
    return true;
  }
  if (ns.startsWith(PERSON_ID_NAMESPACE_PREFIX) || ns.startsWith('dev-lte-live-')) {
    return true;
  }
  if (/^dev-.+-rancher$/.test(ns)) {
    return true;
  }

  return false;
}

/** Verify a private/excluded namespace carries no `field.cattle.io/projectId` annotation or label (S16). */
export function personProjectAssertUnprojected(nsObj) {
  const name = String(nsObj?.metadata?.name || '');
  const hasAnn = !!nsObj?.metadata?.annotations?.[PERSON_PROJECT_ANNOTATION];
  const hasLbl = !!nsObj?.metadata?.labels?.[PERSON_PROJECT_ANNOTATION];

  if (personProjectIsExcludedNamespace(name) && (hasAnn || hasLbl)) {
    throw Object.assign(new Error(`Namespace ${ name } must stay outside any Rancher project (S16).`), { status: 409 });
  }

  return true;
}

/** Build the management.cattle.io/v3 Project manifest without creator RBAC (N1.1). */
export function personProjectBody({ userId, displayName = '', clusterName = PERSON_PROJECT_CLUSTER }) {
  if (!personIdValid(userId)) {
    throw Object.assign(new Error(`"${ userId }" is not a valid Rancher user id.`), { status: 400 });
  }

  return {
    apiVersion: 'management.cattle.io/v3',
    kind:       'Project',
    metadata:   {
      generateName: 'p-',
      namespace:    clusterName,
      labels:       {
        'app.kubernetes.io/part-of': 'dev-extension',
        'dev.rancher.io/kind':       PERSON_PROJECT_KIND,
        'dev.rancher.io/user':       userId,
      },
      annotations: {
        'field.cattle.io/creatorId':   userId,
        [PERSON_PROJECT_CREATOR_RBAC]: '{"created":[]}',
      },
    },
    spec: {
      clusterName,
      displayName: personProjectDisplayName(displayName, userId),
    },
  };
}

/** Build one ProjectRoleTemplateBinding, `userId`'s role in a project. */
export function personProjectBindingBody({
  projectId, prtbNamespace = '', userId, roleTemplateName, clusterName = PERSON_PROJECT_CLUSTER,
}) {
  return {
    apiVersion: 'management.cattle.io/v3',
    kind:       'ProjectRoleTemplateBinding',
    metadata:   {
      name:      `wb-${ roleTemplateName }-${ userId }`.slice(0, 63),
      namespace: String(prtbNamespace || projectId),
      labels:    {
        'app.kubernetes.io/part-of': 'dev-extension',
        'dev.rancher.io/kind':       PERSON_PROJECT_OWNER_ROLES.includes(roleTemplateName) ? 'person-project-owner' : 'person-project-member',
        'dev.rancher.io/user':       userId,
      },
    },
    projectName: `${ clusterName }:${ projectId }`,
    roleTemplateName,
    userName:    userId,
  };
}

/** Poll a newly created Rancher v2.9+ Project until `status.backingNamespace` is populated, falling back to `metadata.name`. */
async function personProjectWaitBackingNamespace({
  k8s, project, projectsPath, projectId,
  pollTimeoutMs = PERSON_PROJECT_POLL_TIMEOUT_MS,
  pollIntervalMs = PERSON_PROJECT_POLL_INTERVAL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (project?.status?.backingNamespace) {
    return String(project.status.backingNamespace).trim();
  }
  const timeout = Math.max(0, Number(pollTimeoutMs) || 0);
  const interval = Math.max(0, Number(pollIntervalMs) || 0);
  const maxAttempts = interval > 0 ? Math.ceil(timeout / interval) : (timeout > 0 ? 1 : 0);
  const deadline = Date.now() + timeout;
  let current = project;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (interval > 0) {
      await sleep(interval);
    }
    const latest = await k8s(`${ projectsPath }/${ projectId }`).catch(() => null);

    if (latest?.status?.backingNamespace) {
      return String(latest.status.backingNamespace).trim();
    }
    if (latest) {
      current = latest;
    }
    if (Date.now() >= deadline) {
      break;
    }
  }

  return personProjectBackingNamespace(current) || projectId;
}

async function personProjectMark(k8s, namespace, userId) {
  await k8s(`/api/v1/namespaces/${ namespace }`, { method: 'PATCH', body: JSON.stringify({ metadata: { labels: { [PERSON_PROJECT_OWNER_LABEL]: userId } } }) });
}

/**
 * Every person's project marked as theirs, also those from an earlier setup or release. One that cannot be marked keeps
 * no other waiting, and is said.
 */
export async function personProjectsMark({ k8s, clusterName = PERSON_PROJECT_CLUSTER }) {
  const [projects, namespaces] = await Promise.all([
    k8s(`/apis/management.cattle.io/v3/namespaces/${ clusterName }/projects?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ PERSON_PROJECT_KIND }`) }`),
    k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent(PERSON_PROJECT_OWNER_LABEL) }`),
  ]);
  const marked = new Map((namespaces?.items || []).map((ns) => [ns.metadata.name, ns.metadata.labels[PERSON_PROJECT_OWNER_LABEL]]));
  const failed = [];

  for (const project of projects?.items || []) {
    const userId = String(project.metadata.labels?.['dev.rancher.io/user'] || '');
    const namespace = personProjectBackingNamespace(project);

    if (personIdValid(userId) && !project.metadata.deletionTimestamp && marked.get(namespace) !== userId) {
      await personProjectMark(k8s, namespace, userId).catch((e) => failed.push(`${ namespace }: ${ e?.message || e }`));
    }
  }
  if (failed.length) {
    throw new Error(`Rancher's own sharing is not refused yet for ${ failed.join('; ') }`);
  }
}

/** What is being done for each person, one call at a time: a grant and a look at once would make two projects. */
const personProjectMaking = new Map();

/**
 * Ensure a Rancher project (`Workbench: <displayName>`) exists for `userId`, with `workbench-owner` theirs and Rancher's
 * role for its maker nobody else's, verify `dev-u-<userId>` stays unprojected (S16), and mark its namespace as that
 * person's. What can't be read or written is an error, but for the mark, which each look makes: calling again goes on.
 */
export async function personProjectEnsure(asked) {
  const { userId } = asked;

  if (!personProjectMaking.has(userId)) {
    personProjectMaking.set(userId, personProjectEnsureNow(asked).finally(() => personProjectMaking.delete(userId)));
  }

  return personProjectMaking.get(userId);
}

async function personProjectEnsureNow({
  k8s, userId, displayName = '', clusterName = PERSON_PROJECT_CLUSTER,
  pollTimeoutMs = PERSON_PROJECT_POLL_TIMEOUT_MS,
  pollIntervalMs = PERSON_PROJECT_POLL_INTERVAL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!personIdValid(userId)) {
    throw Object.assign(new Error(`"${ userId }" is not a valid Rancher user id.`), { status: 400 });
  }
  // Verify the person's private namespace (if present) stays outside any project (S16).
  const privateNs = await k8s(`/api/v1/namespaces/${ personIdNamespace(userId) }`).catch((e) => (personProjectIsStatus(e, 404) ? null : Promise.reject(e)));

  if (privateNs) {
    personProjectAssertUnprojected(privateNs);
  }
  const projectsPath = `/apis/management.cattle.io/v3/namespaces/${ clusterName }/projects`;
  const list = await k8s(`${ projectsPath }?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ PERSON_PROJECT_KIND },dev.rancher.io/user=${ userId }`) }`);
  // Of two, which an earlier version could make, the one the members are read from (projectMembersLoadAll).
  let project = (list?.items || []).filter((p) => !p?.metadata?.deletionTimestamp).at(-1) || null;
  let created = false;

  if (!project) {
    project = await k8s(projectsPath, {
      method: 'POST',
      body:   JSON.stringify(personProjectBody({ userId, displayName, clusterName })),
    });
    created = true;
  }
  const projectId = String(project?.metadata?.name || '');

  if (!projectId) {
    throw Object.assign(new Error(`Project creation for ${ userId } returned no project id.`), { status: 500 });
  }
  const prtbNamespace = await personProjectWaitBackingNamespace({
    k8s, project, projectsPath, projectId, pollTimeoutMs, pollIntervalMs, sleep,
  });
  const prtbPath = `/apis/management.cattle.io/v3/namespaces/${ prtbNamespace }/projectroletemplatebindings`;
  const existingPrtbs = (await k8s(prtbPath))?.items || [];

  // Ensure the owner's `workbench-owner` binding (never `project-owner`, which Rancher's PRTB escalation webhook rejects for dev-api SA).
  for (const roleTemplateName of PERSON_PROJECT_OWNER_ROLES) {
    const has = existingPrtbs.some((p) => p?.userName === userId && p?.roleTemplateName === roleTemplateName && !p?.metadata?.deletionTimestamp);

    if (!has) {
      await k8s(prtbPath, {
        method: 'POST',
        body:   JSON.stringify(personProjectBindingBody({
          projectId, prtbNamespace, userId, roleTemplateName, clusterName,
        })),
      }).catch((e) => Promise.reject(personProjectIsStatus(e, 409) ? Object.assign(new Error('Rancher is still taking away the role they had in their project. Try again in a moment.'), { status: 409 }) : e));
    }
  }
  await personProjectMark(k8s, prtbNamespace, userId)
    .catch((e) => console.error(`[dev-api] project ${ projectId }: Rancher's own sharing is not refused for it yet:`, e?.message || e));

  const maker = existingPrtbs.find((p) => p?.metadata?.name === PERSON_PROJECT_MAKER);

  // Last, so that a refusal keeps nothing else from being done (N1.1).
  if (maker?.userName && maker.userName !== userId) {
    await k8s(`${ prtbPath }/${ PERSON_PROJECT_MAKER }`, { method: 'DELETE' }).catch((e) => (personProjectIsStatus(e, 404) ? null : Promise.reject(e)));
  }

  return {
    projectId,
    fullProjectId:    `${ clusterName }:${ projectId }`,
    backingNamespace: prtbNamespace,
    displayName:      String(project?.spec?.displayName || personProjectDisplayName(displayName, userId)),
    created,
  };
}
