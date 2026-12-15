// Multi-user P1.8's migration, `grants`: the RBAC bindings that hand a Claude login, or more, to accounts that should
// not hold it (spec S9 and S10; inventory-workloads.md, 2.2).
//
// - S9: every workspace's account `dev-<ws>/dev-workspace` can get, update and patch `dev-system/claude-credentials`,
//   the one shared Claude login, through RoleBinding `dev-system/creds-dev-workspace-dev-<ws>`. Workspace pods run no
//   claude (TOOLS_NO_CLAUDE=1), so each binding goes. Apply these only on a build that no longer makes them (P1.8's
//   server.mjs and api.ts change): an older one makes the binding again on the workspace's next ensure.
// - S10: bindings whose subjects' namespaces no longer exist - `creds-dev-global-terminal-*`, CRB
//   `dev-global-terminal` (namespace create/delete and pod exec cluster-wide), and `creds-dev-workspace-dev-*` of a
//   deleted workspace. They grant nothing today, and anyone who makes one of those namespaces again inherits them.
//
// M1 to M7, as the other migrations: `plan` reads and writes nothing, and its report is the explicit list - each
// binding by namespace, name and uid, its subjects and role, why it goes, and a copy to put back (a binding holds no
// secret); `apply` deletes one planned binding, by uid, after checking again what made it plannable (S10: every
// subject's namespace is still absent; S9: it is still the binding the plan saw); one already gone answers `already`;
// `restore` creates it again from the copy. The runner (migrate-p1.mjs, P1.2) stores the report, pins it by its hash
// and calls these one item at a time.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP1Grants` or
// `MIGRATE_P1_GRANTS_`. Everything outside is handed in (`deps`), and the choosing is pure (migrateP1GrantsClassify).

/**
 * @typedef {object} MigrateP1GrantsDeps
 * @property {(path: string, init?: object) => Promise<object>} k8s the apiserver, throwing with `status` (404 when absent)
 */

const MIGRATE_P1_GRANTS_RBAC = '/apis/rbac.authorization.k8s.io/v1';
const MIGRATE_P1_GRANTS_NAMESPACE = 'dev-system';
const MIGRATE_P1_GRANTS_SECRET_ROLE = 'claude-credentials';
const MIGRATE_P1_GRANTS_WORKSPACE_SA = 'dev-workspace';

/** The names this migration looks at; nothing else is ever planned. */
export const MIGRATE_P1_GRANTS_WORKSPACE = /^creds-dev-workspace-(dev-.+)$/;
export const MIGRATE_P1_GRANTS_TERMINAL = /^creds-dev-global-terminal-.+$/;
export const MIGRATE_P1_GRANTS_CRB = 'dev-global-terminal';

function migrateP1GrantsSubjects(binding) {
  return (binding?.subjects || []).map((s) => ({ kind: String(s?.kind || ''), name: String(s?.name || ''), namespace: String(s?.namespace || '') }));
}

/** The namespaces a binding's subjects live in, or null when one has none (a User or Group, which S10 cannot judge). */
function migrateP1GrantsSubjectNamespaces(subjects) {
  if (!subjects.length || subjects.some((s) => s.kind !== 'ServiceAccount' || !s.namespace)) {
    return null;
  }

  return [...new Set(subjects.map((s) => s.namespace))].sort();
}

/** What `restore` creates: the binding as it was, without what the apiserver assigns. */
function migrateP1GrantsCopy(binding, kind) {
  const m = binding?.metadata || {};

  return {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind,
    metadata:   {
      name: String(m.name || ''),
      ...(kind === 'RoleBinding' ? { namespace: String(m.namespace || '') } : {}),
      ...(m.labels ? { labels: { ...m.labels } } : {}),
      ...(m.annotations ? { annotations: Object.fromEntries(Object.entries(m.annotations).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')) } : {}),
    },
    roleRef:  { ...(binding?.roleRef || {}) },
    subjects: (binding?.subjects || []).map((s) => ({ ...s })),
  };
}

function migrateP1GrantsItem(binding, kind, criterion, why, will) {
  const m = binding.metadata || {};
  const name = String(m.name || '');
  const namespace = kind === 'RoleBinding' ? String(m.namespace || '') : '';

  return {
    id:       kind === 'RoleBinding' ? `rolebinding:${ namespace }/${ name }` : `clusterrolebinding:${ name }`,
    kind,
    criterion,
    namespace,
    name,
    uid:      String(m.uid || ''),
    path:     kind === 'RoleBinding' ? `${ MIGRATE_P1_GRANTS_RBAC }/namespaces/${ namespace }/rolebindings/${ name }` : `${ MIGRATE_P1_GRANTS_RBAC }/clusterrolebindings/${ name }`,
    subjects: migrateP1GrantsSubjects(binding),
    roleRef:  { kind: String(binding.roleRef?.kind || ''), name: String(binding.roleRef?.name || '') },
    why,
    will,
    copy:     migrateP1GrantsCopy(binding, kind),
  };
}

/**
 * The plan, from lists: dev-system's RoleBindings, every ClusterRoleBinding, and the names of the namespaces that
 * exist. Answers the items in a fixed order (S10 before S9, then by id) and what it looked at and left, with why.
 */
export function migrateP1GrantsClassify({ roleBindings = [], clusterRoleBindings = [], namespaces = [] } = {}) {
  const present = new Set(namespaces.map(String));
  const items = [];
  const left = [];
  const judge = (binding, kind, s9) => {
    const name = String(binding?.metadata?.name || '');
    const subjects = migrateP1GrantsSubjects(binding);
    const held = migrateP1GrantsSubjectNamespaces(subjects);

    if (!held) {
      left.push({ name, why: 'a subject is not a ServiceAccount in a namespace, so whether it is stale cannot be told' });

      return;
    }
    const absent = held.filter((ns) => !present.has(ns));

    if (absent.length === held.length) {
      items.push(migrateP1GrantsItem(binding, kind, 'S10', `subject namespace absent (${ absent.join(', ') })`,
        `${ kind } ${ name } is deleted; it names only namespaces that no longer exist, so nobody uses it, and whoever made one of them again would inherit it.`));

      return;
    }
    if (!s9) {
      left.push({ name, why: `subject namespace ${ held.filter((ns) => present.has(ns)).join(', ') } exists` });

      return;
    }
    const wsNamespace = MIGRATE_P1_GRANTS_WORKSPACE.exec(name)[1];
    const expected = subjects.length === 1 && subjects[0].name === MIGRATE_P1_GRANTS_WORKSPACE_SA && subjects[0].namespace === wsNamespace;
    const role = binding.roleRef || {};

    if (!expected || role.kind !== 'Role' || role.name !== MIGRATE_P1_GRANTS_SECRET_ROLE) {
      left.push({ name, why: `not the shape dev-api made (one subject ${ wsNamespace }/${ MIGRATE_P1_GRANTS_WORKSPACE_SA }, Role ${ MIGRATE_P1_GRANTS_SECRET_ROLE })` });

      return;
    }
    items.push(migrateP1GrantsItem(binding, kind, 'S9', `grants ${ wsNamespace }/${ MIGRATE_P1_GRANTS_WORKSPACE_SA } the shared Claude login (${ MIGRATE_P1_GRANTS_NAMESPACE }/${ MIGRATE_P1_GRANTS_SECRET_ROLE })`,
      `RoleBinding ${ name } is deleted; workspace ${ wsNamespace }'s pod no longer reads or overwrites the Claude login, which it never uses (it runs no claude).`));
  };

  for (const rb of roleBindings) {
    const name = String(rb?.metadata?.name || '');

    if (String(rb?.metadata?.namespace || '') !== MIGRATE_P1_GRANTS_NAMESPACE) {
      continue;
    }
    if (MIGRATE_P1_GRANTS_TERMINAL.test(name)) {
      judge(rb, 'RoleBinding', false);
    } else if (MIGRATE_P1_GRANTS_WORKSPACE.test(name)) {
      judge(rb, 'RoleBinding', true);
    }
  }
  for (const crb of clusterRoleBindings) {
    if (String(crb?.metadata?.name || '') === MIGRATE_P1_GRANTS_CRB) {
      judge(crb, 'ClusterRoleBinding', false);
    }
  }
  const rank = { S10: 0, S9: 1 };

  items.sort((a, b) => rank[a.criterion] - rank[b.criterion] || a.id.localeCompare(b.id));
  left.sort((a, b) => a.name.localeCompare(b.name));

  return {
    items,
    counts: {
      s9: items.filter((i) => i.criterion === 'S9').length, s10: items.filter((i) => i.criterion === 'S10').length, left: left.length,
    },
    notes: { left },
  };
}

async function migrateP1GrantsPlan(deps) {
  const [rbs, crbs, nss] = await Promise.all([
    deps.k8s(`${ MIGRATE_P1_GRANTS_RBAC }/namespaces/${ MIGRATE_P1_GRANTS_NAMESPACE }/rolebindings`),
    deps.k8s(`${ MIGRATE_P1_GRANTS_RBAC }/clusterrolebindings`),
    deps.k8s('/api/v1/namespaces'),
  ]);

  return migrateP1GrantsClassify({
    roleBindings:        rbs?.items || [],
    clusterRoleBindings: crbs?.items || [],
    namespaces:          (nss?.items || []).map((n) => String(n?.metadata?.name || '')),
  });
}

function migrateP1GrantsResult(item, state, why = '') {
  return { id: item.id, state, ...(why ? { why } : {}) };
}

async function migrateP1GrantsGet(deps, path) {
  try {
    return await deps.k8s(path);
  } catch (e) {
    if (e?.status === 404) {
      return null;
    }
    throw e;
  }
}

/** Whether the binding found is still the one planned: same uid, same subjects, same role. */
function migrateP1GrantsSame(item, now) {
  return String(now?.metadata?.uid || '') === item.uid &&
    JSON.stringify(migrateP1GrantsSubjects(now)) === JSON.stringify(item.subjects) &&
    String(now?.roleRef?.kind || '') === item.roleRef.kind && String(now?.roleRef?.name || '') === item.roleRef.name;
}

async function migrateP1GrantsApply(item, deps) {
  try {
    const now = await migrateP1GrantsGet(deps, item.path);

    if (!now) {
      return migrateP1GrantsResult(item, 'already');
    }
    if (!migrateP1GrantsSame(item, now)) {
      return migrateP1GrantsResult(item, 'skipped', 'the binding changed since the plan, or is another one of the same name');
    }
    if (item.criterion === 'S10') {
      for (const ns of [...new Set(item.subjects.map((s) => s.namespace))]) {
        if (await migrateP1GrantsGet(deps, `/api/v1/namespaces/${ encodeURIComponent(ns) }`)) {
          return migrateP1GrantsResult(item, 'skipped', `subject namespace ${ ns } exists again`);
        }
      }
    }
    await deps.k8s(item.path, {
      method: 'DELETE',
      body:   JSON.stringify({ apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid: item.uid } }),
    });
    const back = await migrateP1GrantsGet(deps, item.path);

    return back && String(back.metadata?.uid || '') === item.uid ? migrateP1GrantsResult(item, 'failed', 'the binding is still there after the delete') : migrateP1GrantsResult(item, 'applied');
  } catch (e) {
    return migrateP1GrantsResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

async function migrateP1GrantsRestore(item, deps) {
  try {
    const now = await migrateP1GrantsGet(deps, item.path);

    if (now) {
      return migrateP1GrantsResult(item, 'nothing', String(now.metadata?.uid || '') === item.uid ? 'it was never deleted' : 'a binding of that name exists again');
    }
    const collection = item.path.slice(0, item.path.lastIndexOf('/'));

    await deps.k8s(collection, { method: 'POST', body: JSON.stringify(item.copy) });
    const back = await migrateP1GrantsGet(deps, item.path);

    return back && JSON.stringify(migrateP1GrantsSubjects(back)) === JSON.stringify(item.subjects) ? migrateP1GrantsResult(item, 'restored') : migrateP1GrantsResult(item, 'failed', 'the binding did not read back as created');
  } catch (e) {
    // Creating a binding needs the rights it grants, or `bind`: a refusal here says which.
    return migrateP1GrantsResult(item, 'failed', `putting it back failed: ${ String(e?.message || e).slice(0, 200) }`);
  }
}

/** `grants`: no workspace account holds the Claude login, and no binding names a namespace that is gone. */
export const MIGRATE_P1_GRANTS = {
  name:    'grants',
  label:   'Workspaces lose access they no longer need',
  count:   (report) => ({ bindings: (report?.items || []).length }),
  title:   'Workspaces lose the Claude login, and stale grants are removed',
  plan:    migrateP1GrantsPlan,
  apply:   migrateP1GrantsApply,
  restore: migrateP1GrantsRestore,
};
