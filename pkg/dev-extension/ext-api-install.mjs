// The objects external-services-api is made of, as the page installs them (api.ts,
// ensureExternalServicesApi) beside dev-api. A plain module, so tests/refactor-stepB1.test.mjs can
// check each body rather than read api.ts as text.
//
// The source ConfigMap is not here: it is written by the same helper that writes dev-api's
// (api.ts, ensureSourceConfigMap), which is where the lessons about writing one live - the version
// label, the key-by-key comparison, never rolling onto a source whose write failed.

export const EXT_API_NAME = 'external-services-api';
/**
 * The ClusterRole (and its binding) that lets the service read a workspace's Installation, which is
 * how a workspace's credential request is placed as its owner (step B3, ext-api/credential-service.mjs).
 * A second object rather than a rule added to EXT_API_NAME's: the page writes that role's rules
 * whole (api.ts, ensureRules), so a tab still on a release before B3 would take the rule out again
 * on every load. A tab that does not know this name leaves it alone.
 */
export const EXT_API_INSTALLATIONS = 'external-services-api-installations';
export const EXT_API_PORT = 8080;
/** Where the GitHub store's items are kept in the pod: the hostPath dev-api kept them on before B1. */
export const EXT_API_STORE_MOUNT = '/github-store';

/**
 * @param {{ namespace: string, workspacesHostPath: string }} options
 *   `workspacesHostPath` is the node directory dev-api mounts as /dev-workspaces; the store's files
 *   are its `.github-store`, so the move from dev-api lost nothing and needed no copy.
 */
export function extApiObjects({ namespace, workspacesHostPath }) {
  const name = EXT_API_NAME;
  const labels = { app: name };
  const roleRef = (kind) => ({ apiGroup: 'rbac.authorization.k8s.io', kind, name });
  const subjects = [{ kind: 'ServiceAccount', name, namespace }];

  return {
    labels,
    serviceAccount: { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { namespace, name, labels } },
    // Cluster-scoped because a TokenReview is: asking the apiserver whose a caller's token is, which
    // is how a caller is let in (ext-api/caller-auth.mjs). Nothing else.
    clusterRole: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'ClusterRole',
      metadata:   { name, labels },
      rules:      [{ apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] }],
    },
    clusterRoleBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding', metadata: { name, labels }, roleRef: roleRef('ClusterRole'), subjects,
    },
    // Step B3: `get` on an Installation by name, which is what says whose a workspace is. Not `list`:
    // a request names its workspace (its account's namespace), and nothing here needs the others.
    installationsRole: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'ClusterRole',
      metadata:   { name: EXT_API_INSTALLATIONS, labels },
      rules:      [{ apiGroups: ['appsplus.io'], resources: ['appinstances'], verbs: ['get'] }],
    },
    installationsBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'ClusterRoleBinding',
      metadata:   { name: EXT_API_INSTALLATIONS, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: EXT_API_INSTALLATIONS },
      subjects,
    },
    // The per-person secret stores, which are where the tokens are: one labelled LIST of them in
    // dev-system, so a Role there and `list` alone. Reading a Secret by name is never needed. Jira's
    // and Confluence's tokens (step B2) are keys of the same stores, so the same LIST carries them
    // and nothing was added for them.
    role: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'Role',
      metadata:   { namespace, name, labels },
      // And the cluster's settings, one ConfigMap by name: where Jira and Confluence are.
      rules:      [{ apiGroups: [''], resources: ['secrets'], verbs: ['list'] }, {
        apiGroups: [''], resourceNames: ['dev-settings'], resources: ['configmaps'], verbs: ['get'],
      }],
    },
    roleBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: { namespace, name, labels }, roleRef: roleRef('Role'), subjects,
    },
    deployment: {
      apiVersion: 'apps/v1',
      kind:       'Deployment',
      metadata:   { namespace, name, labels },
      spec:       {
        replicas: 1,
        // Said rather than inherited, as dev-api's is: a release rolls this (the page's roll after a
        // source write), and the new pod is Ready before the old one goes, so dev-api's calls always
        // have somewhere to land. The two overlap for a second or two; see github-service.mjs.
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
              ports:   [{ name: 'http', containerPort: EXT_API_PORT }],
              env:     [
                { name: 'PORT', value: String(EXT_API_PORT) },
                // The apiserver's own CA, so node verifies it rather than being told not to.
                { name: 'NODE_EXTRA_CA_CERTS', value: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt' },
                { name: 'GITHUB_STORE_DIR', value: `${ EXT_API_STORE_MOUNT }/items` },
              ],
              volumeMounts: [
                { name: 'seed', mountPath: '/seed', readOnly: true },
                { name: 'github-store', mountPath: EXT_API_STORE_MOUNT },
              ],
              readinessProbe: { httpGet: { path: '/', port: EXT_API_PORT }, periodSeconds: 5 },
            }],
            volumes: [
              { name: 'seed', configMap: { name } },
              { name: 'github-store', hostPath: { path: `${ workspacesHostPath }/.github-store`, type: 'DirectoryOrCreate' } },
            ],
          },
        },
      },
    },
    // In-cluster only: a ClusterIP, which is what dev-api and, since B3, a workspace's credential
    // helper reach it by.
    service: {
      apiVersion: 'v1',
      kind:       'Service',
      metadata:   { namespace, name, labels },
      spec:       {
        type: 'ClusterIP', selector: labels, ports: [{ name: 'http', port: EXT_API_PORT, targetPort: 'http' }],
      },
    },
  };
}
