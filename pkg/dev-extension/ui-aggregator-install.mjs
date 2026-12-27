// The objects ui-aggregator-api is made of, as the page installs them (api.ts, ensureUiAggregatorApi),
// and the fields of each the page owns. A plain module, so tests/refactor-stepC1.test.mjs and
// refactor-stepC2.test.mjs check the bodies rather than reading api.ts as text.
//
// Its own process: a Deployment in dev-system with its own ServiceAccount, run from its own source
// ConfigMap. The source ConfigMap is not here: it is written by the helper that writes dev-api's and
// external-services-api's (api.ts, ensureSourceConfigMap), which holds the lessons about writing one -
// the version label, a later release left alone, never rolling onto a source whose write failed.
//
//   - the ServiceAccount the process runs as, and its rights, each narrowed to its own objects: a Role
//     in dev-system for its TLS Secret (create; get and update by name), a RoleBinding in kube-system to
//     `extension-apiserver-authentication-reader` (the role Kubernetes ships for reading the front
//     proxy's CA and header names), and a ClusterRole to get and patch its own APIService by name, so it
//     keeps the caBundle current when it renews its CA without a page open;
//   - since C2, the same ClusterRole lets it `impersonate` users, groups, uids and the four extras Rancher
//     sends (UI_AGG_FORWARDED_EXTRAS), so it can make a change as the person who asked for it. Kubernetes
//     cannot narrow impersonation to "whoever is calling": this account can act as anyone, so the
//     process's code (ui-aggregator-api/impersonate.mjs) is part of the cluster's trust base, and is the
//     only thing standing between this right and any user. Not `serviceaccounts`: the page's callers are
//     people, and the process refuses a service account before it would need the right;
//   - a ClusterRole letting every authenticated caller `get`/`list` whoami, which the apiserver checks
//     before it forwards anything (a whoami is the caller's own identity, as SelfSubjectReview is);
//   - since C2, a ClusterRole granting `get`, `patch` and `update` on workspaces/scale, bound to no one:
//     it is aggregated into Kubernetes' `admin` and `edit`, which already grant scaling a namespace's
//     Deployments, so whoever holds either in a workspace's namespace may ask this API to scale it too,
//     and passes the second check (the Deployment's scale, as them). The owner, a Rancher admin, holds
//     cluster-admin on this cluster and so both rights already;
//   - since C3, a rule in the Role to mint a token for its own account (`create` on
//     `serviceaccounts/token`, by its own name): the token it sends dev-api, minted for dev-api's
//     audience, which dev-api reviews to believe who the caller is (ui-aggregator-api/dev-api.mjs);
//   - since C3, a ClusterRole granting `get` and `list` on workspaces and workspacestatuses, bound to no
//     one: it is aggregated into `view`, `edit` and `admin`, as Kubernetes' own read-only resources are;
//   - since C4a, a ClusterRole granting `create`, `update`, `patch` and `delete` on devapis/proxy (the
//     page's writes to dev-api), bound to no one: it is aggregated into `edit` and `admin`, which already
//     grant those verbs on `services/proxy`, so whoever could write through dev-api's service proxy in
//     dev-system may write through this, and nobody new. No new right for the process: it forwards with
//     the token it mints for dev-api since C3, and impersonates no one for these. Since P1.3 also `get`
//     there, for the page's reads, which `edit` and `admin` grant on `services/proxy` too, so again
//     nobody new;
//   - since C4b, a ClusterRole granting each of the writes made as the caller its one verb (patch on
//     cloudcredentials/propagate, create on ranchercredentials, delete on
//     installations; patch on secretstores until multi-user P3.5; update on agentcredentials until P3.13), bound to no one: aggregated into `edit` and `admin`,
//     which grant those verbs on the Secrets behind the first three, so whoever may change those Secrets
//     in their namespace may ask this API to, and passes the second check as themselves. installations
//     are cluster-scoped, so only a cluster-wide binding grants them, and the second check is Apps
//     Plus's own (delete appinstances), which edit and admin do not carry. No new right for the process:
//     these are made through C2's impersonation, which is unchanged;
//   - since C5, a ClusterRole granting `get` on streams/proxy (the page's streams: a WebSocket's
//     upgrade is a GET, and so is an event stream), bound to no one: aggregated into `edit` and
//     `admin`, which already grant `get` on `services/proxy`, the road those streams took before, so
//     whoever could open them through dev-api's service proxy in dev-system may open them through this,
//     and nobody new. Not into `view`: a terminal types into an agent's pane, and the apiserver can only
//     ever check a socket's `get`. No new right for the process: it opens them with the token it mints
//     for dev-api since C3;
//   - since P1.5 none of the five roles above is aggregated into `admin`, `edit` or `view` any more
//     (spec S13: no Workbench rule in a stock role). Each is bound to no one, so only cluster-admin
//     reaches them until phase 5 binds them in Workbench's own role; a role made before keeps its
//     `aggregate-to-*` labels until the page rewrites it (UI_AGG_OWNED.rules reads them as a change, and
//     api.ts' ensureVersioned drops them), and Kubernetes then takes its rules out of the stock roles.
//     The "aggregated into" above is how each was reached until then;
//   - since P1.7, `update` on installationvalues in the kube writers' role (spec S14): an Installation's credential
//     values, written as the caller into `dev-values-<name>` in dev-system, so the apiserver's second check is
//     theirs on that Secret. No new right for the process;
//   - the Deployment: one replica, rolled with a surge so a serving pod is always there, Ready only
//     while it serves TLS with a certificate the APIService trusts (its `/readyz`);
//   - the Service in front of it;
//   - the APIService, created only once the Service reaches a Ready pod that names its caBundle.
//
// Not here, on purpose: `system:auth-delegator` (nothing makes a TokenReview or SubjectAccessReview;
// the front proxy's certificate is the authentication and the apiserver has already authorized the
// request, and a change made as the caller is authorized again by the apiserver), and a
// PodDisruptionBudget (with one replica it could only allow an eviction, which is no budget, or forbid
// every node drain).

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_SERVICE_PORT, UI_AGG_PORT, UI_AGG_TLS_SECRET, UI_AGG_WHOAMI, UI_AGG_CALLERS, UI_AGG_READY_PATH,
  UI_AGG_WORKSPACES, UI_AGG_SCALE, UI_AGG_SCALERS, UI_AGG_FORWARDED_EXTRAS, UI_AGG_STATUSES, UI_AGG_READERS, UI_AGG_DEVAPIS, UI_AGG_PROXY, UI_AGG_WRITERS,
  UI_AGG_KUBE_WRITERS, UI_AGG_CLOUD_CREDENTIALS, UI_AGG_PROPAGATE, UI_AGG_RANCHER_CREDENTIALS, UI_AGG_INSTALLATIONS,
  UI_AGG_INSTALLATION_VALUES, UI_AGG_STREAMS, UI_AGG_STREAMERS,
} from './ui-aggregator-api/names.mjs';
import { uiAggGroupEnv } from './ui-aggregator-group.mjs';
import { SERVICE_READINESS } from './service-requests.mjs';

/** The RoleBinding in kube-system that lets the process read the front proxy's settings. */
export const UI_AGG_AUTH_READER = 'ui-aggregator-api-auth-reader';

/** The ClusterRole an administrator may bind to let a non-admin edit cluster defaults (P4.6, F40.4-F40.5). Bound to no one by default. */
export const WORKBENCH_DEFAULTS_EDITOR = 'workbench-defaults-editor';

/** The ClusterRole bound to people (or a Rancher group) given access to Workbench (P5.1, F1, N1). */
export const WORKBENCH_USER = 'workbench-user';

/** The three Rancher project RoleTemplates for Workbench projects (P5.1, S28, N1.1, N2.9). */
export const WORKBENCH_OWNER_ROLE = 'workbench-owner';
export const WORKBENCH_COLLABORATOR_ROLE = 'workbench-collaborator';
export const WORKBENCH_VIEWER_ROLE = 'workbench-viewer';
export const WORKBENCH_ROLE_TEMPLATES = [WORKBENCH_OWNER_ROLE, WORKBENCH_COLLABORATOR_ROLE, WORKBENCH_VIEWER_ROLE];

/** ConfigMap in dev-system holding Workbench project owners and cluster admins for admission policies (P5.1, S28, S29). */
export const WORKBENCH_ADMISSION_CM = 'workbench-admission';

/** S28 ValidatingAdmissionPolicy name and refusal wording (design.md §4.5, Designer §2.3). */
export const WORKBENCH_ROLES_POLICY = 'workbench-roles.dev.rancher.io';
export const WORKBENCH_ROLES_REFUSAL = 'This is a Workbench project, so it shares only through Workbench roles. Choose Workbench viewer or Workbench collaborator.';

/** S29 ValidatingAdmissionPolicy name and refusal wording. */
export const WORKBENCH_NAMESPACES_POLICY = 'workbench-namespaces.dev.rancher.io';
export const WORKBENCH_NAMESPACES_REFUSAL = 'Only Workbench or an administrator can create or change dev-* or dev.rancher.io/* namespaces.';

/**
 * Where the APIService sorts among groups. Rancher's own `ext.cattle.io` and metrics-server use 100;
 * only the order of groups that serve the same resource names depends on it, and nothing else serves
 * `whoami`.
 */
const UI_AGG_PRIORITY = 100;

/** @param {{ namespace: string }} options */
export function uiAggregatorObjects({ namespace }) {
  const name = UI_AGG_NAME;
  const labels = { app: name };
  const rbac = 'rbac.authorization.k8s.io';
  const account = [{ kind: 'ServiceAccount', name, namespace }];

  return {
    labels,
    serviceAccount: { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { namespace, name, labels } },
    role: {
      apiVersion: `${ rbac }/v1`,
      kind:       'Role',
      metadata:   { namespace, name, labels },
      rules:      [
        // `create` cannot be narrowed by name (the object has none until it is made).
        { apiGroups: [''], resources: ['secrets'], verbs: ['create'] },
        {
          apiGroups: [''], resources: ['secrets'], resourceNames: [UI_AGG_TLS_SECRET], verbs: ['get', 'update'],
        },
        // Its token for dev-api (C3), from its own account and no other.
        {
          apiGroups: [''], resources: ['serviceaccounts/token'], resourceNames: [name], verbs: ['create'],
        },
      ],
    },
    roleBinding: {
      apiVersion: `${ rbac }/v1`, kind: 'RoleBinding', metadata: { namespace, name, labels }, roleRef: { apiGroup: rbac, kind: 'Role', name }, subjects: account,
    },
    authReaderBinding: {
      apiVersion: `${ rbac }/v1`,
      kind:       'RoleBinding',
      metadata:   { namespace: 'kube-system', name: UI_AGG_AUTH_READER, labels },
      roleRef:    { apiGroup: rbac, kind: 'Role', name: 'extension-apiserver-authentication-reader' },
      subjects:   account,
    },
    clusterRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name, labels },
      rules:      [
        {
          apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [UI_AGG_APISERVICE], verbs: ['get', 'patch'],
        },
        // Acting as the caller (C2). No resourceNames: the callers are whoever Rancher authenticates.
        { apiGroups: [''], resources: ['users', 'groups'], verbs: ['impersonate'] },
        { apiGroups: ['authentication.k8s.io'], resources: ['uids', ...UI_AGG_FORWARDED_EXTRAS.map((key) => `userextras/${ key }`)], verbs: ['impersonate'] },
      ],
    },
    clusterRoleBinding: {
      apiVersion: `${ rbac }/v1`, kind: 'ClusterRoleBinding', metadata: { name, labels }, roleRef: { apiGroup: rbac, kind: 'ClusterRole', name }, subjects: account,
    },
    callersRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_CALLERS, labels },
      rules:      [{ apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_WHOAMI], verbs: ['get', 'list'] }],
    },
    callersBinding: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRoleBinding',
      metadata:   { name: UI_AGG_CALLERS, labels },
      roleRef:    { apiGroup: rbac, kind: 'ClusterRole', name: UI_AGG_CALLERS },
      subjects:   [{ apiGroup: rbac, kind: 'Group', name: 'system:authenticated' }],
    },
    scalersRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_SCALERS, labels },
      rules: [{ apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_WORKSPACES }/${ UI_AGG_SCALE }`], verbs: ['get', 'patch', 'update'] }],
    },
    readersRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_READERS, labels },
      rules: [{ apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_WORKSPACES, UI_AGG_STATUSES], verbs: ['get', 'list'] }],
    },
    writersRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_WRITERS, labels },
      rules: [{ apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_DEVAPIS }/${ UI_AGG_PROXY }`], verbs: ['get', 'create', 'update', 'patch', 'delete'] }],
    },
    kubeWritersRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_KUBE_WRITERS, labels },
      rules: [
        { apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_CLOUD_CREDENTIALS }/${ UI_AGG_PROPAGATE }`], verbs: ['patch'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_RANCHER_CREDENTIALS], verbs: ['create'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_INSTALLATIONS], verbs: ['delete'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_INSTALLATION_VALUES], verbs: ['update'] },
      ],
    },
    streamsRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_STREAMERS, labels },
      rules: [{ apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_STREAMS }/${ UI_AGG_PROXY }`], verbs: ['get'] }],
    },
    defaultsEditorRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: WORKBENCH_DEFAULTS_EDITOR, labels },
      rules:      [{ apiGroups: ['dev.rancher.io'], resources: ['defaults'], verbs: ['update'] }],
    },
    deployment: {
      apiVersion: 'apps/v1',
      kind:       'Deployment',
      metadata:   { namespace, name, labels },
      spec:       {
        replicas: 1,
        // The new pod is Ready before the old one goes, so a release never leaves the APIService with
        // nothing to reach; a release whose pod never becomes Ready leaves the old one serving.
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec:     {
            serviceAccountName: name,
            containers:         [{
              name:    'api',
              image:   'node:24',
              command: ['node', '/seed/server.mjs'],
              ports:   [{ name: 'https', containerPort: UI_AGG_PORT }],
              env:     [
                { name: 'PORT', value: String(UI_AGG_PORT) },
                // The apiserver's own CA, so node verifies it rather than being told not to.
                { name: 'NODE_EXTRA_CA_CERTS', value: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt' },
                // The group it serves, when it is not the first one (ui-aggregator-group.mjs).
                ...uiAggGroupEnv(),
              ],
              volumeMounts:   [{ name: 'seed', mountPath: '/seed', readOnly: true }],
              // Over HTTPS on the serving port, so Ready means the listener answers TLS; the path says
              // whether the certificate it serves is one the APIService trusts.
              readinessProbe: { httpGet: { scheme: 'HTTPS', path: UI_AGG_READY_PATH, port: 'https' }, ...SERVICE_READINESS[UI_AGG_NAME] },
            }],
            volumes: [{ name: 'seed', configMap: { name } }],
          },
        },
      },
    },
    service: {
      apiVersion: 'v1',
      kind:       'Service',
      metadata:   { namespace, name, labels },
      spec:       {
        type: 'ClusterIP', selector: labels, ports: [{ name: 'https', port: UI_AGG_SERVICE_PORT, targetPort: 'https' }],
      },
    },
    /** The APIService, with the caBundle the serving pod reported (base64 PEM). Never `insecureSkipTLSVerify`. */
    apiService: (caBundle) => ({
      apiVersion: 'apiregistration.k8s.io/v1',
      kind:       'APIService',
      metadata:   { name: UI_AGG_APISERVICE, labels },
      spec:       {
        group:                UI_AGG_GROUP,
        version:              UI_AGG_VERSION,
        service:              { namespace, name, port: UI_AGG_SERVICE_PORT },
        caBundle,
        groupPriorityMinimum: UI_AGG_PRIORITY,
        versionPriority:      UI_AGG_PRIORITY,
      },
    }),
    /** Phase 5 (P5.1) multi-user access objects to ensure alongside the aggregator. */
    installAccess: () => {
      const access = workbenchAccessObjects({ namespace });

      return {
        workbenchUserRole:  access.workbenchUserRole,
        admissionConfigMap: workbenchAdmissionConfigMap({ namespace }),
        roleTemplates:      uiAggregatorRoleTemplates(access),
        admissionPolicies:  uiAggregatorAdmissionPolicies(access),
      };
    },
  };
}

/** A value with its object keys sorted, so two answers compare equal whatever order the apiserver gave them in. */
function uiAggCanonical(value) {
  if (Array.isArray(value)) {
    return value.map(uiAggCanonical);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, uiAggCanonical(value[key])]));
  }

  return value;
}

/** The labels that put a ClusterRole's rules into Kubernetes' stock roles, which no Workbench role carries since P1.5. */
export const UI_AGG_AGGREGATE_LABEL = /^rbac\.authorization\.k8s\.io\/aggregate-to-/;

/**
 * The fields of each object the page keeps current, as a projection of an object: compared between
 * what is live and what this release wants, so a field the apiserver defaults (a port's protocol, a
 * Service's clusterIP) or another writer owns (the APIService's caBundle, which the process keeps) never
 * reads as a change.
 */
export const UI_AGG_OWNED = {
  // With the role's aggregation labels (P1.5): a role from before that still carries one reads as changed, and is rewritten without it.
  rules:      (o) => uiAggCanonical({
    rules:     (o?.rules || []).map((r) => ({ ...r, resourceNames: r.resourceNames || [] })),
    aggregate: Object.keys(o?.metadata?.labels || {}).filter((key) => UI_AGG_AGGREGATE_LABEL.test(key)).sort(),
  }),
  service:    (o) => uiAggCanonical({
    type: o?.spec?.type || 'ClusterIP', selector: o?.spec?.selector || {}, ports: (o?.spec?.ports || []).map((p) => ({ name: p.name, port: p.port, targetPort: p.targetPort })),
  }),
  apiService: (o) => uiAggCanonical({
    group:                 o?.spec?.group,
    version:               o?.spec?.version,
    service:               { namespace: o?.spec?.service?.namespace, name: o?.spec?.service?.name, port: o?.spec?.service?.port || 443 },
    groupPriorityMinimum:  o?.spec?.groupPriorityMinimum,
    versionPriority:       o?.spec?.versionPriority,
    insecureSkipTLSVerify: !!o?.spec?.insecureSkipTLSVerify,
  }),
  roleTemplate: (o) => uiAggCanonical({
    displayName:       o?.displayName || '',
    description:       o?.description || '',
    context:           o?.context || '',
    roleTemplateNames: o?.roleTemplateNames || [],
    rules:             (o?.rules || []).map((r) => ({ ...r, resourceNames: r.resourceNames || [] })),
  }),
  admissionPolicy: (o) => uiAggCanonical({
    failurePolicy:    o?.spec?.failurePolicy || 'Fail',
    paramKind:        o?.spec?.paramKind || null,
    matchConstraints: o?.spec?.matchConstraints || null,
    variables:        o?.spec?.variables || [],
    validations:      o?.spec?.validations || [],
  }),
  admissionBinding: (o) => uiAggCanonical({
    policyName:        o?.spec?.policyName || '',
    validationActions: o?.spec?.validationActions || [],
    paramRef:          o?.spec?.paramRef || null,
  }),
};

/**
 * The live object with this release's owned fields put in, for a PUT: everything else the live object
 * has (its resourceVersion, a clusterIP, the caBundle the process set) is kept. An APIService whose
 * caBundle is empty takes the wanted one, so one made without it is mended.
 */
export function uiAggMerge(kind, live, wanted) {
  if (kind === 'rules') {
    return { ...live, rules: wanted.rules };
  }
  if (kind === 'roleTemplate') {
    return {
      ...live,
      displayName:       wanted.displayName,
      description:       wanted.description,
      context:           wanted.context,
      roleTemplateNames: wanted.roleTemplateNames,
      rules:             wanted.rules,
    };
  }
  if (kind === 'service' || kind === 'admissionPolicy' || kind === 'admissionBinding') {
    return { ...live, spec: { ...live.spec, ...wanted.spec } };
  }

  return { ...live, spec: { ...live.spec, ...wanted.spec, insecureSkipTLSVerify: false, caBundle: live.spec?.caBundle || wanted.spec.caBundle } };
}

/**
 * Phase 5 (P5.1) multi-user access objects: the `workbench-user` ClusterRole, the three Rancher project
 * RoleTemplates (`workbench-owner`, `workbench-collaborator`, `workbench-viewer`), and the S28/S29
 * ValidatingAdmissionPolicy + Binding pairs. Separate from `uiAggregatorObjects()` until the setup
 * installer wires them in, keeping the setup consent snapshot consistent.
 *
 * @param {{ namespace?: string }} [options]
 */
export function workbenchAccessObjects({ namespace = 'dev-system' } = {}) {
  const labels = { app: UI_AGG_NAME };
  const rbac = 'rbac.authorization.k8s.io';

  return {
    workbenchUserRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: WORKBENCH_USER, labels },
      rules:      [
        { apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_WORKSPACES }/${ UI_AGG_SCALE }`], verbs: ['get', 'patch', 'update'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_WORKSPACES, UI_AGG_STATUSES], verbs: ['get', 'list'] },
        { apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_DEVAPIS }/${ UI_AGG_PROXY }`], verbs: ['get', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_CLOUD_CREDENTIALS }/${ UI_AGG_PROPAGATE }`], verbs: ['patch'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_RANCHER_CREDENTIALS], verbs: ['create'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_INSTALLATIONS], verbs: ['delete'] },
        { apiGroups: [UI_AGG_GROUP], resources: [UI_AGG_INSTALLATION_VALUES], verbs: ['update'] },
        { apiGroups: [UI_AGG_GROUP], resources: [`${ UI_AGG_STREAMS }/${ UI_AGG_PROXY }`], verbs: ['get'] },
      ],
    },
    workbenchViewerRoleTemplate: {
      apiVersion:        'management.cattle.io/v3',
      kind:              'RoleTemplate',
      metadata:          { name: WORKBENCH_VIEWER_ROLE, labels },
      displayName:       'Workbench viewer',
      description:       'Sees the owner\'s workspaces and reads their conversations.',
      context:           'project',
      builtin:           false,
      external:          false,
      hidden:            false,
      locked:            false,
      administrative:    false,
      roleTemplateNames: [],
      rules:             [
        { apiGroups: [''], resources: ['pods', 'pods/log', 'services', 'configmaps', 'events'], verbs: ['get', 'list', 'watch'] },
        { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list', 'watch'] },
      ],
    },
    workbenchCollaboratorRoleTemplate: {
      apiVersion:        'management.cattle.io/v3',
      kind:              'RoleTemplate',
      metadata:          { name: WORKBENCH_COLLABORATOR_ROLE, labels },
      displayName:       'Workbench collaborator',
      description:       'Works in the owner\'s workspaces as themselves, and can change the code the owner\'s commands run, so can act with the owner\'s GitHub and Rancher access through it.',
      context:           'project',
      builtin:           false,
      external:          false,
      hidden:            false,
      locked:            false,
      administrative:    false,
      roleTemplateNames: [],
      rules:             [
        { apiGroups: [''], resources: ['pods', 'pods/log', 'services', 'configmaps', 'events'], verbs: ['get', 'list', 'watch'] },
        { apiGroups: [''], resources: ['pods/exec'], verbs: ['create', 'get'] },
        { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list', 'watch'] },
        { apiGroups: ['apps'], resources: ['deployments/scale'], verbs: ['get', 'update', 'patch'] },
      ],
    },
    workbenchOwnerRoleTemplate: {
      apiVersion:        'management.cattle.io/v3',
      kind:              'RoleTemplate',
      metadata:          { name: WORKBENCH_OWNER_ROLE, labels },
      displayName:       'Workbench owner',
      description:       'The person this project belongs to. Not for anyone else.',
      context:           'project',
      builtin:           false,
      external:          false,
      hidden:            false,
      locked:            false,
      administrative:    false,
      roleTemplateNames: [],
      rules:             [
        { apiGroups: [''], resources: ['pods', 'pods/log', 'services', 'configmaps', 'events'], verbs: ['get', 'list', 'watch'] },
        { apiGroups: [''], resources: ['pods/exec'], verbs: ['create', 'get'] },
        { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list', 'watch'] },
        { apiGroups: ['apps'], resources: ['deployments/scale'], verbs: ['get', 'update', 'patch'] },
      ],
    },
    workbenchRolesPolicy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicy',
      metadata:   { name: WORKBENCH_ROLES_POLICY, labels },
      spec:       {
        failurePolicy:    'Fail',
        paramKind:        { apiVersion: 'v1', kind: 'ConfigMap' },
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
          { name: 'isSystem', expression: "variables.actor in ['system:serviceaccount:dev-system:dev-api', 'system:serviceaccount:cattle-fleet-system:fleet-agent', 'system:serviceaccount:cattle-fleet-local-system:fleet-agent']" },
          { name: 'isOwner', expression: "variables.isWorkbench && variables.user != '' && params.data[variables.projectKey] == variables.user" },
        ],
        validations: [{
          expression: "!variables.isWorkbench || (variables.role in ['workbench-viewer', 'workbench-collaborator']) || (variables.isOwner && (variables.role in ['project-owner', 'workbench-owner'])) || (variables.isSystem && variables.isOwner)",
          message:    WORKBENCH_ROLES_REFUSAL,
        }],
      },
    },
    workbenchRolesBinding: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicyBinding',
      metadata:   { name: WORKBENCH_ROLES_POLICY, labels },
      spec:       {
        policyName:        WORKBENCH_ROLES_POLICY,
        validationActions: ['Deny'],
        paramRef:          { name: WORKBENCH_ADMISSION_CM, namespace, parameterNotFoundAction: 'Allow' },
      },
    },
    workbenchNamespacesPolicy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicy',
      metadata:   { name: WORKBENCH_NAMESPACES_POLICY, labels },
      spec:       {
        failurePolicy:    'Fail',
        paramKind:        { apiVersion: 'v1', kind: 'ConfigMap' },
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
          { name: 'isAllowedActor', expression: "variables.actor in ['system:serviceaccount:dev-system:dev-api', 'system:serviceaccount:cattle-fleet-system:fleet-agent', 'system:serviceaccount:cattle-fleet-local-system:fleet-agent'] || ('system:masters' in request.userInfo.groups) || variables.admins.contains('\"' + variables.actor + '\"')" },
        ],
        validations: [{
          expression: '!variables.isWorkbenchNs || variables.isAllowedActor',
          message:    WORKBENCH_NAMESPACES_REFUSAL,
        }],
      },
    },
    workbenchNamespacesBinding: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicyBinding',
      metadata:   { name: WORKBENCH_NAMESPACES_POLICY, labels },
      spec:       {
        policyName:        WORKBENCH_NAMESPACES_POLICY,
        validationActions: ['Deny'],
        paramRef:          { name: WORKBENCH_ADMISSION_CM, namespace, parameterNotFoundAction: 'Allow' },
      },
    },
  };
}

/** Initial dev-system/workbench-admission ConfigMap so S28/S29 paramRef resolves immediately on install (P5.1). */
export function workbenchAdmissionConfigMap({ namespace = 'dev-system' } = {}) {
  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   WORKBENCH_ADMISSION_CM,
      labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'admission-config' },
    },
    data: {
      projects: '{}',
      admins:   '[]',
    },
  };
}

/** Installer hook: the three Workbench project RoleTemplates to ensure on local (P5.1, S28, N1.1). */
export function uiAggregatorRoleTemplates(objects = workbenchAccessObjects()) {
  return [
    { type: 'management.cattle.io.roletemplates', owned: 'roleTemplate', body: objects.workbenchViewerRoleTemplate },
    { type: 'management.cattle.io.roletemplates', owned: 'roleTemplate', body: objects.workbenchCollaboratorRoleTemplate },
    { type: 'management.cattle.io.roletemplates', owned: 'roleTemplate', body: objects.workbenchOwnerRoleTemplate },
  ];
}

/** Installer hook: the S28 and S29 ValidatingAdmissionPolicy and Binding objects to ensure on local (P5.1). */
export function uiAggregatorAdmissionPolicies(objects = workbenchAccessObjects()) {
  return [
    { type: 'admissionregistration.k8s.io.validatingadmissionpolicies', owned: 'admissionPolicy', body: objects.workbenchRolesPolicy },
    { type: 'admissionregistration.k8s.io.validatingadmissionpolicybindings', owned: 'admissionBinding', body: objects.workbenchRolesBinding },
    { type: 'admissionregistration.k8s.io.validatingadmissionpolicies', owned: 'admissionPolicy', body: objects.workbenchNamespacesPolicy },
    { type: 'admissionregistration.k8s.io.validatingadmissionpolicybindings', owned: 'admissionBinding', body: objects.workbenchNamespacesBinding },
  ];
}
