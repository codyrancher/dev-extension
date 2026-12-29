// Whether the admission policies Workbench installs (ui-aggregator-install.mjs) hold: one that was deleted, whose new
// rule the apiserver did not take (V84), or that it reads old data for (V94) refuses nothing, and nobody hears of it. So
// the Lease holder asks for what each rule must refuse and each policy must let through, by dry run, which stores nothing.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `policyCheck` or
// `POLICY_CHECK_`.
import { personProjectBackingNamespace, PERSON_PROJECT_CLUSTER, PERSON_PROJECT_KIND } from './person-project.mjs';

/** How often it asks while nothing changed; a policy, a binding or a person's project that did is asked about at once. */
export const POLICY_CHECK_EVERY_MS = 10 * 60_000;
/** The name the namespaces policy refuses to dev-api too (WORKBENCH_CHECK_NAMESPACE). No workspace's name starts with a dash. */
export const POLICY_CHECK_NAMESPACE = 'dev--policy-check';
export const POLICY_CHECK_POLICIES = { namespaces: 'workbench-namespaces.dev.rancher.io', roles: 'workbench-roles.dev.rancher.io' };

/** What is asked: whether `policy` must refuse it, and `what` it is, in words. `namespace` is dev-api's own, `projects` people's. */
export function policyCheckTries(namespace, projects) {
  const make = (name) => ({
    policy: POLICY_CHECK_POLICIES.namespaces,
    path:   '/api/v1/namespaces',
    body:   { apiVersion: 'v1', kind: 'Namespace', metadata: { name } },
  });
  const share = (from, project, roleTemplateName) => ({
    policy: POLICY_CHECK_POLICIES.roles,
    path:   `/apis/management.cattle.io/v3/namespaces/${ from }/projectroletemplatebindings`,
    body:   {
      apiVersion: 'management.cattle.io/v3', kind: 'ProjectRoleTemplateBinding', metadata: { name: 'policy-check', namespace: from }, projectName: `${ PERSON_PROJECT_CLUSTER }:${ project }`, roleTemplateName, userName: 'policy-check',
    },
  });

  return [
    { ...make(POLICY_CHECK_NAMESPACE), refuse: true, what: 'a namespace named like Workbench\'s' },
    { ...make('dev-policy-check'), refuse: false, what: 'Workbench\'s own namespaces' },
    { ...share(namespace, 'policy-check', 'workbench-viewer'), refuse: true, what: 'a Workbench role given from another project\'s namespace' },
    ...projects.map((p) => ({ ...share(p.namespace, p.name, 'project-member'), refuse: true, what: 'Rancher\'s own roles in project', project: p.name })),
    ...projects.slice(0, 1).map((p) => ({ ...share(p.namespace, p.name, 'workbench-viewer'), refuse: false, what: 'Workbench\'s roles in project', project: p.name })),
  ];
}

/**
 * Whether `policy` refused a dry run that ended in `error` (null: it was taken), or null when that does not say. The
 * apiserver asks its policies before the webhooks that check, so what one of those refused had passed them.
 */
export function policyCheckRefused(error, policy) {
  const said = String(error?.message || '');

  if (!error || error.status === 409 || /admission webhook "[^"]+" (?:denied the request|does not support dry run)/.test(said)) {
    return false;
  }

  return said.includes(`ValidatingAdmissionPolicy '${ policy }' `) || null;
}

/**
 * `look()` asks when it is time to, and `report()` is what it found, as a row of /system/health's services: `down` once
 * two looks in a row find something wrong, since an update changes the policies one after the other.
 */
export function policyCheckFor({
  k8s, namespace, log, now = Date.now,
}) {
  const row = { state: 'unknown', reason: 'not asked yet' };
  let asked = { of: '', at: 0 };
  let wrong = '';

  async function list(path, selector) {
    // A Kubernetes that doesn't know such policies has none that hold.
    const answer = await k8s(`${ path }?labelSelector=${ encodeURIComponent(selector) }`).catch((e) => (e?.status === 404 ? {} : Promise.reject(e)));

    return (answer.items || []).filter((o) => !o.metadata.deletionTimestamp);
  }

  async function look() {
    const [policies, bindings, projects] = await Promise.all([
      list('/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicies', 'app=ui-aggregator-api'),
      list('/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicybindings', 'app=ui-aggregator-api'),
      list(`/apis/management.cattle.io/v3/namespaces/${ PERSON_PROJECT_CLUSTER }/projects`, `dev.rancher.io/kind=${ PERSON_PROJECT_KIND }`),
    ]);
    const of = JSON.stringify([...policies, ...bindings].map((o) => [o.metadata.uid, o.metadata.generation]).concat(projects.map((o) => o.metadata.uid)).sort());

    if (!wrong && of === asked.of && now() - asked.at < POLICY_CHECK_EVERY_MS) {
      return;
    }
    const there = (policy) => [policies, bindings].every((all) => all.some((o) => o.metadata.name === policy));
    const tries = policyCheckTries(namespace, projects.map((p) => ({ name: p.metadata.name, namespace: personProjectBackingNamespace(p) })));
    const answers = await Promise.all(tries.map((t) => k8s(`${ t.path }?dryRun=All`, { method: 'POST', body: JSON.stringify(t.body) }).then(() => null, (e) => e)));
    const refused = answers.map((error, i) => policyCheckRefused(error, tries[i].policy));
    const said = new Map();

    tries.filter((t, i) => refused[i] !== null && refused[i] !== t.refuse).forEach(({ policy, refuse, what, project }) => {
      const one = there(policy) ? `${ policy } ${ refuse ? 'does not refuse' : 'refuses' } ${ what }` : `${ policy } is not on the cluster`;

      said.set(one, [...(said.get(one) || []), ...(project && there(policy) ? [project] : [])]);
    });
    const found = [...said].map(([one, where]) => [one, where.join(', ')].filter(Boolean).join(' ')).join('; ');
    const untold = refused.indexOf(null);

    if (!found && untold >= 0) {
      // No evidence either way: what was found before stands, and it is asked again at the next look.
      asked = { of: '', at: 0 };
      if (row.state === 'unknown') {
        row.reason = `could not be asked: ${ String(answers[untold].message || answers[untold]).slice(0, 200) }`;
      }

      return;
    }
    if (!found || wrong) {
      if (found && found !== row.reason) {
        log(found);
      }
      Object.assign(row, found ? { state: 'down', reason: found } : { state: 'ready', reason: '' });
    }
    asked = { of, at: now() };
    wrong = found;
  }

  return { look, report: () => ({ ...row }) };
}
