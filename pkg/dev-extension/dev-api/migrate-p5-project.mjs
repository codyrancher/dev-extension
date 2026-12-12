// Multi-user phase 5's migration `project-adopt` (P5.11; designs/multi-user/phase5-plan.md §2.8, §3 P5.11;
// M1-M8, M10, M12): creates the adopted person's Rancher project (`Workbench: <name>`), moves their existing
// non-excluded `dev-*` workspace namespaces into that project with `baseline` Pod Security, and records `projectId`
// on their person record and AppInstances — non-destructively (M10: never restarts running pods).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `migrateP5` or `MIGRATE_P5_`.
import { personIdNamespace, PERSON_ID_RECORD } from '../person-id.mjs';
import {
  personProjectEnsure, personProjectIsExcludedNamespace, PERSON_PROJECT_ANNOTATION,
} from './person-project.mjs';
import {
  ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE, ADMISSION_CONFIG_WORKSPACE_LABEL,
} from './admission-config.mjs';
import { PERSON_RECORD_KEY } from './person-record.mjs';
import { migrateP2Short } from './migrate-p2.mjs';

export const MIGRATE_P5_PROJECT_NAME = 'project-adopt';
export const MIGRATE_P5_PROJECT_BY = `migration:${ MIGRATE_P5_PROJECT_NAME }`;
export const MIGRATE_P5_PSS_ENFORCE = 'pod-security.kubernetes.io/enforce';
export const MIGRATE_P5_PSS_VERSION = 'pod-security.kubernetes.io/enforce-version';

/** Phase 5's migration registry (1 entry: `project-adopt`), using Designer §2.2's exact label. */
export const MIGRATE_P5_REGISTRY = [
  {
    name:  MIGRATE_P5_PROJECT_NAME,
    step:  'P5.11',
    phase: 5,
    label: 'Move existing workspaces into their person\'s Rancher project',
  },
];

/** Tag each entry of the runner's list with its phase (5, 4, 3, 2, or 1). */
export function migrateP5Phased(list, phase2 = [], phase3 = [], phase4 = []) {
  const two = new Set((phase2 || []).map((r) => r.name));
  const three = new Set((phase3 || []).map((r) => r.name));
  const four = new Set((phase4 || []).map((r) => r.name));
  const five = new Set(MIGRATE_P5_REGISTRY.map((r) => r.name));

  return (Array.isArray(list) ? list : []).map((m) => ({
    ...m,
    phase: five.has(m?.name) ? 5 : four.has(m?.name) ? 4 : three.has(m?.name) ? 3 : two.has(m?.name) ? 2 : 1,
  }));
}

/**
 * Namespaces skipped by `project-adopt` (S16): `rancher`, `extension-live`, `dev-system`, `dev-agents`,
 * `dev-u-*`, `dev-lte-live*`, `dev-*-rancher`, `cattle-*`, `kube-*`, and `default`.
 */
export function migrateP5ExcludedNamespace(namespace) {
  const ns = String(namespace || '').trim();

  if (!ns || personProjectIsExcludedNamespace(ns)) {
    return true;
  }
  if (ns === 'rancher' || ns === 'extension-live' || ns === 'default') {
    return true;
  }
  if (ns.startsWith('cattle-') || ns.startsWith('kube-') || ns.endsWith('-extension-live')) {
    return true;
  }

  return false;
}

function migrateP5Get(k8s, url) {
  return k8s(url).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

async function migrateP5Where(deps) {
  const person = await deps.adopted();
  const ns = person ? personIdNamespace(String(person.userId || '')) : '';

  return person && ns ? { person, ns } : null;
}

/** Plan: list existing local workspaces owned by the adopted person, skipping S16 excluded namespaces; write nothing. */
async function migrateP5ProjectPlan(deps) {
  const where = await migrateP5Where(deps);

  if (!where) {
    return {
      items:  [],
      counts: { workspaces: 0, projectedWorkspaces: 0 },
      notes:  ['Nobody is adopted, so there are no workspaces to move into a project.'],
    };
  }
  const allInstances = (await Promise.resolve().then(() => deps.instances()).catch(() => [])) || [];
  const allNamespaces = (await Promise.resolve().then(() => deps.namespaces()).catch(() => [])) || [];
  const nsByName = new Map(allNamespaces.map((n) => [String(n?.metadata?.name || ''), n]));
  const workspaces = [];
  const skipped = [];

  for (const inst of allInstances) {
    const owner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');
    const wsName = String(inst?.metadata?.labels?.['dev.rancher.io/workspace'] || inst?.metadata?.name || '');
    const wsNs = String(inst?.spec?.namespace || (wsName ? `dev-${ wsName }` : ''));

    if (!wsName || owner !== where.person.owner) {
      continue;
    }
    if (migrateP5ExcludedNamespace(wsNs)) {
      skipped.push(wsNs);
      continue;
    }
    const nsObj = nsByName.get(wsNs);

    workspaces.push({
      name:         wsName,
      namespace:    wsNs,
      uid:          String(inst?.metadata?.uid || ''),
      nsUid:        String(nsObj?.metadata?.uid || ''),
      hadProjectId: String(nsObj?.metadata?.annotations?.[PERSON_PROJECT_ANNOTATION] || ''),
      hadPss:       String(nsObj?.metadata?.labels?.[MIGRATE_P5_PSS_ENFORCE] || ''),
    });
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name));

  return {
    items: [{
      id:          MIGRATE_P5_PROJECT_NAME,
      kind:        'project',
      person:      migrateP2Short(deps.hash, where.person.owner),
      userId:      String(where.person.userId || ''),
      displayName: String(where.person.displayName || ''),
      workspaces,
      skipped,
      counts:      { workspaces: workspaces.length, projectedWorkspaces: workspaces.length },
    }],
    counts: { workspaces: workspaces.length, projectedWorkspaces: workspaces.length },
    notes:  [
      'Creates the adopted person\'s Rancher project and assigns their existing workspace namespaces to it without restarting running pods (M10).',
    ],
  };
}

/** Apply: ensure `Workbench: <name>` project, record `projectId`, and patch namespace/AppInstance metadata (M10). */
async function migrateP5ProjectApply(item, deps) {
  const where = await migrateP5Where(deps);

  if (!where || migrateP2Short(deps.hash, where.person.owner) !== item.person) {
    return { state: 'failed', why: 'The adopted person is not the one planned: plan again.' };
  }
  const project = await personProjectEnsure({
    k8s:           deps.k8s,
    userId:        where.person.userId,
    displayName:   where.person.displayName || item.displayName || '',
    syncAdmission: true,
  });
  // Record projectId on dev-u-<id>/person ConfigMap.
  const personCm = await migrateP5Get(deps.k8s, `/api/v1/namespaces/${ where.ns }/configmaps/${ PERSON_ID_RECORD }`);

  if (personCm?.data?.[PERSON_RECORD_KEY]) {
    try {
      const parsed = JSON.parse(personCm.data[PERSON_RECORD_KEY]);

      if (parsed.projectId !== project.projectId) {
        const nextRecord = { ...parsed, projectId: project.projectId };

        await deps.k8s(`/api/v1/namespaces/${ where.ns }/configmaps/${ PERSON_ID_RECORD }`, {
          method: 'PUT',
          body:   JSON.stringify({
            ...personCm,
            metadata: {
              ...personCm.metadata,
              annotations: { ...(personCm.metadata?.annotations || {}), 'dev.rancher.io/written-by': MIGRATE_P5_PROJECT_BY },
            },
            data: { ...(personCm.data || {}), [PERSON_RECORD_KEY]: `${ JSON.stringify(nextRecord, null, 2) }\n` },
          }),
        });
      }
    } catch { /* non-fatal if record parse fails */ }
  }
  const moved = [];
  const skipped = [];
  const instancesBase = deps.instancesPath || '/apis/appsplus.io/v1alpha1/appinstances';

  for (const ws of item.workspaces || []) {
    if (migrateP5ExcludedNamespace(ws.namespace)) {
      skipped.push(ws.namespace);
      continue;
    }
    // Patch namespace metadata ONLY (projectId + baseline PSS + provenance) — never restarts running pods (M10).
    const nsObj = await migrateP5Get(deps.k8s, `/api/v1/namespaces/${ ws.namespace }`);

    if (nsObj) {
      await deps.k8s(`/api/v1/namespaces/${ ws.namespace }`, {
        method: 'PATCH',
        body:   JSON.stringify({
          metadata: {
            annotations: {
              [PERSON_PROJECT_ANNOTATION]:  project.fullProjectId,
              'dev.rancher.io/written-by':  MIGRATE_P5_PROJECT_BY,
            },
            labels: {
              [MIGRATE_P5_PSS_ENFORCE]:          'baseline',
              [MIGRATE_P5_PSS_VERSION]:          'latest',
              [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE,
              [ADMISSION_CONFIG_WORKSPACE_LABEL]:  ws.name,
              'dev.rancher.io/project':          project.projectId,
            },
          },
        }),
      });
    }
    // Patch AppInstance label + spec.values.projectId if present.
    const inst = await migrateP5Get(deps.k8s, `${ instancesBase }/${ ws.name }`);

    if (inst) {
      await deps.k8s(`${ instancesBase }/${ ws.name }`, {
        method: 'PATCH',
        body:   JSON.stringify({
          metadata: {
            labels: { 'dev.rancher.io/project': project.projectId },
          },
          spec: {
            values: { projectId: project.fullProjectId },
          },
        }),
      });
    }
    moved.push(ws.namespace);
  }

  return {
    state:         'applied',
    projectId:     project.projectId,
    fullProjectId: project.fullProjectId,
    moved,
    skipped,
  };
}

/** Undo (M7): removes `projectId` from adopted workspaces that had none before; keeps project & all data/pods intact. */
async function migrateP5ProjectRestore(item, deps) {
  const restored = [];
  const instancesBase = deps.instancesPath || '/apis/appsplus.io/v1alpha1/appinstances';

  for (const ws of item.workspaces || []) {
    if (migrateP5ExcludedNamespace(ws.namespace) || ws.hadProjectId) {
      continue;
    }
    const nsObj = await migrateP5Get(deps.k8s, `/api/v1/namespaces/${ ws.namespace }`);

    if (nsObj) {
      await deps.k8s(`/api/v1/namespaces/${ ws.namespace }`, {
        method: 'PATCH',
        body:   JSON.stringify({
          metadata: {
            annotations: { [PERSON_PROJECT_ANNOTATION]: null },
            labels:      { 'dev.rancher.io/project': null },
          },
        }),
      });
    }
    const inst = await migrateP5Get(deps.k8s, `${ instancesBase }/${ ws.name }`);

    if (inst) {
      await deps.k8s(`${ instancesBase }/${ ws.name }`, {
        method: 'PATCH',
        body:   JSON.stringify({
          metadata: { labels: { 'dev.rancher.io/project': null } },
          spec:     { values: { projectId: null } },
        }),
      });
    }
    restored.push(ws.namespace);
  }

  return { state: 'restored', restored };
}

/** Verify (M12): person record names a projectId and every planned workspace namespace carries projectId + baseline PSS. */
async function migrateP5ProjectVerify(item, deps) {
  const where = await migrateP5Where(deps);

  if (!where) {
    return { ok: false, why: 'nobody is adopted' };
  }
  const personCm = await migrateP5Get(deps.k8s, `/api/v1/namespaces/${ where.ns }/configmaps/${ PERSON_ID_RECORD }`);
  let projectId = '';

  try {
    projectId = String(JSON.parse(personCm?.data?.[PERSON_RECORD_KEY] || '{}')?.projectId || '');
  } catch { /* handled below */ }
  if (!projectId) {
    return { ok: false, why: 'person record has no projectId' };
  }
  const wantFull = `local:${ projectId }`;

  for (const ws of item.workspaces || []) {
    if (migrateP5ExcludedNamespace(ws.namespace)) {
      continue;
    }
    const nsObj = await migrateP5Get(deps.k8s, `/api/v1/namespaces/${ ws.namespace }`);

    if (!nsObj) {
      continue;
    }
    if (nsObj.metadata?.annotations?.[PERSON_PROJECT_ANNOTATION] !== wantFull) {
      return { ok: false, why: `namespace ${ ws.namespace } is not assigned to ${ wantFull }` };
    }
    if (nsObj.metadata?.labels?.[MIGRATE_P5_PSS_ENFORCE] !== 'baseline') {
      return { ok: false, why: `namespace ${ ws.namespace } does not enforce baseline Pod Security` };
    }
  }

  return { ok: true };
}

/** `project-adopt`, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P5_PROJECT = {
  name:    MIGRATE_P5_PROJECT_NAME,
  title:   'Create the adopted person\'s Rancher project and move their existing workspaces into it without restarting pods',
  label:   'Move existing workspaces into their person\'s Rancher project',
  plan:    migrateP5ProjectPlan,
  apply:   migrateP5ProjectApply,
  restore: migrateP5ProjectRestore,
  verify:  migrateP5ProjectVerify,
  count:   (report) => ({
    workspaces:          (report?.items || []).reduce((sum, item) => sum + (item.counts?.workspaces || 0), 0),
    projectedWorkspaces: (report?.items || []).reduce((sum, item) => sum + (item.counts?.projectedWorkspaces || 0), 0),
  }),
};
