// The objects ui-aggregator-api is made of, as the page installs them (api.ts, ensureUiAggregatorApi),
// and the fields of each the page owns. A plain module, so tests/refactor-stepC1.test.mjs checks the
// bodies rather than reading api.ts as text.
//
// No Deployment and no source ConfigMap: the service runs in dev-api's process (ui-aggregator-api/
// aggregator.mjs), so it ships in dev-api's source and is rolled with it, by the helper that never
// rolls onto a source whose write failed (api.ts, ensureSourceConfigMap). What is here is what the
// apiserver needs to reach it and what it needs to read and keep its own TLS:
//
//   - the Service in front of dev-api's pods on the HTTPS port, which is also how dev-api's module
//     learns it is installed on this cluster;
//   - a Role in dev-system for its TLS Secret (create; get and update by name) and to read its Service,
//     and the RoleBinding to dev-api's account;
//   - a RoleBinding in kube-system to `extension-apiserver-authentication-reader`, the role Kubernetes
//     ships for reading the front proxy's CA and header names;
//   - a ClusterRole to get and patch its own APIService, by name, so it can keep the caBundle current
//     when it renews its CA without a page open;
//   - a ClusterRole letting every authenticated caller `get`/`list` whoami, which the apiserver checks
//     before it forwards anything (a whoami is the caller's own identity, as SelfSubjectReview is);
//   - the APIService, created only once dev-api says it is serving, with the caBundle dev-api reports.
//
// Not here, on purpose: `system:auth-delegator` (nothing makes a TokenReview or SubjectAccessReview;
// the front proxy's certificate is the authentication and the apiserver has already authorized the
// request) and any `impersonate` right (writes as the caller are step C2's).

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_SERVICE_PORT, UI_AGG_PORT, UI_AGG_TLS_SECRET, UI_AGG_WHOAMI, UI_AGG_CALLERS,
} from './ui-aggregator-api/names.mjs';

/** The RoleBinding in kube-system that lets dev-api read the front proxy's settings. */
export const UI_AGG_AUTH_READER = 'ui-aggregator-api-auth-reader';

/**
 * Where the APIService sorts among groups. Rancher's own `ext.cattle.io` and metrics-server use 100;
 * only the order of groups that serve the same resource names depends on it, and nothing else serves
 * `whoami`.
 */
const UI_AGG_PRIORITY = 100;

/**
 * @param {{ namespace: string, devApi: string, devApiLabels: Record<string, string> }} options
 *   `devApi` is dev-api's ServiceAccount (in `namespace`) and `devApiLabels` its pods' labels, which
 *   the Service selects: the aggregator is served from those pods.
 */
export function uiAggregatorObjects({ namespace, devApi, devApiLabels }) {
  const labels = { app: UI_AGG_NAME };
  const rbac = 'rbac.authorization.k8s.io';
  const devApiAccount = [{ kind: 'ServiceAccount', name: devApi, namespace }];

  return {
    labels,
    service: {
      apiVersion: 'v1',
      kind:       'Service',
      metadata:   { namespace, name: UI_AGG_NAME, labels },
      // By number, not name: dev-api's Deployment does not declare 8443 (see names.mjs).
      spec:       {
        type: 'ClusterIP', selector: devApiLabels, ports: [{ name: 'https', port: UI_AGG_SERVICE_PORT, targetPort: UI_AGG_PORT }],
      },
    },
    role: {
      apiVersion: `${ rbac }/v1`,
      kind:       'Role',
      metadata:   { namespace, name: UI_AGG_NAME, labels },
      rules:      [
        // `create` cannot be narrowed by name (the object has none until it is made).
        { apiGroups: [''], resources: ['secrets'], verbs: ['create'] },
        {
          apiGroups: [''], resources: ['secrets'], resourceNames: [UI_AGG_TLS_SECRET], verbs: ['get', 'update'],
        },
        {
          apiGroups: [''], resources: ['services'], resourceNames: [UI_AGG_NAME], verbs: ['get'],
        },
      ],
    },
    roleBinding: {
      apiVersion: `${ rbac }/v1`,
      kind:       'RoleBinding',
      metadata:   { namespace, name: UI_AGG_NAME, labels },
      roleRef:    { apiGroup: rbac, kind: 'Role', name: UI_AGG_NAME },
      subjects:   devApiAccount,
    },
    authReaderBinding: {
      apiVersion: `${ rbac }/v1`,
      kind:       'RoleBinding',
      metadata:   { namespace: 'kube-system', name: UI_AGG_AUTH_READER, labels },
      roleRef:    { apiGroup: rbac, kind: 'Role', name: 'extension-apiserver-authentication-reader' },
      subjects:   devApiAccount,
    },
    clusterRole: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRole',
      metadata:   { name: UI_AGG_NAME, labels },
      rules:      [{
        apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [UI_AGG_APISERVICE], verbs: ['get', 'patch'],
      }],
    },
    clusterRoleBinding: {
      apiVersion: `${ rbac }/v1`,
      kind:       'ClusterRoleBinding',
      metadata:   { name: UI_AGG_NAME, labels },
      roleRef:    { apiGroup: rbac, kind: 'ClusterRole', name: UI_AGG_NAME },
      subjects:   devApiAccount,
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
    /** The APIService, with the caBundle dev-api reported (base64 PEM). Never `insecureSkipTLSVerify`. */
    apiService: (caBundle) => ({
      apiVersion: 'apiregistration.k8s.io/v1',
      kind:       'APIService',
      metadata:   { name: UI_AGG_APISERVICE, labels },
      spec:       {
        group:                UI_AGG_GROUP,
        version:              UI_AGG_VERSION,
        service:              { namespace, name: UI_AGG_NAME, port: UI_AGG_SERVICE_PORT },
        caBundle,
        groupPriorityMinimum: UI_AGG_PRIORITY,
        versionPriority:      UI_AGG_PRIORITY,
      },
    }),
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

/**
 * The fields of each object the page keeps current, as a projection of an object: compared between
 * what is live and what this release wants, so a field the apiserver defaults (a port's protocol, a
 * Service's clusterIP) or another writer owns (the APIService's caBundle, which dev-api keeps) never
 * reads as a change.
 */
export const UI_AGG_OWNED = {
  rules:      (o) => uiAggCanonical((o?.rules || []).map((r) => ({ ...r, resourceNames: r.resourceNames || [] }))),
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
};

/**
 * The live object with this release's owned fields put in, for a PUT: everything else the live object
 * has (its resourceVersion, a clusterIP, the caBundle dev-api set) is kept. An APIService whose
 * caBundle is empty takes the wanted one, so one made without it is mended.
 */
export function uiAggMerge(kind, live, wanted) {
  if (kind === 'rules') {
    return { ...live, rules: wanted.rules };
  }
  if (kind === 'service') {
    return { ...live, spec: { ...live.spec, ...wanted.spec } };
  }

  return { ...live, spec: { ...live.spec, ...wanted.spec, insecureSkipTLSVerify: false, caBundle: live.spec?.caBundle || wanted.spec.caBundle } };
}
