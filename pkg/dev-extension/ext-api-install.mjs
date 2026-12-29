// The objects external-services-api is made of, as the page installs them (api.ts,
// ensureExternalServicesApi) beside dev-api. A plain module, so tests/refactor-stepB1.test.mjs can
// check each body rather than read api.ts as text.
//
// The source ConfigMap is not here: it is written by the same helper that writes dev-api's
// (api.ts, ensureSourceConfigMap), which is where the lessons about writing one live - the version
// label, the key-by-key comparison, never rolling onto a source whose write failed.

import { PROOF_KEY_MOUNT, PROOF_KEY_SECRET } from './workspace-proof.mjs';
import { NODE_USERS, NODE_USERS_MOUNT } from './node-folders.mjs';
import { SERVICE_READINESS } from './service-requests.mjs';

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
 * Whether git and gh refuse a workspace command with no proof (multi-user P1.6b): `enforce` from the third release
 * (R3, phase1-plan-rev1.md's release order), `report` before it. A page load writes it into the Deployment and moves
 * an install's weaker mode up to it (api.ts, ensureTemplate), so with nothing set by hand an upgraded install enforces.
 */
export const EXT_API_GITHUB_PROOF = 'enforce';
/**
 * The pod template's annotation an administrator sets a mode by, either way, which wins over the release's. A page
 * load keeps the live template's annotations, so it outlasts every rewrite:
 * kubectl -n dev-system patch deploy/external-services-api --type merge \
 *   -p '{"spec":{"template":{"metadata":{"annotations":{"dev.rancher.io/github-proof":"report"}}}}}'
 * and the same with `null` for the value to go back to the release's. The pod restarts onto it.
 */
export const EXT_API_GITHUB_PROOF_SET = 'dev.rancher.io/github-proof';

/**
 * @param {{ namespace: string, workspacesHostPath: string, usersHostPath?: string }} options
 *   `workspacesHostPath` is the node directory dev-api mounts as /dev-workspaces; the store's files
 *   are its `.github-store`, so the move from dev-api lost nothing and needed no copy.
 *   `usersHostPath` is where each person's home is on the node (node-folders.mjs, NODE_USERS, read
 *   when this is called, after the page has chosen its node folder).
 */
export function extApiObjects({ namespace, workspacesHostPath, usersHostPath = NODE_USERS }) {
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
    // Multi-user P1.6a: Rancher's users, listed only to find the private namespace of an owner who is not
    // a local principal (../person-id.mjs); the token itself is read by a Role in that namespace alone.
    // Multi-user phase 2: `get` on a namespace by name, to read a person record only where it may be one, in the
    // user's own namespace in no project (ext-api/person-store.mjs). A namespace says nothing more than its labels.
    // V85: `list` on who a project is shared with, names and roles only, to give a collaborator's commands their own
    // credentials in the owner's workspace and nobody else's (ext-api/server.mjs, memberRoleOf).
    installationsRole: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'ClusterRole',
      metadata:   { name: EXT_API_INSTALLATIONS, labels },
      rules:      [
        { apiGroups: ['appsplus.io'], resources: ['appinstances'], verbs: ['get'] }, { apiGroups: ['management.cattle.io'], resources: ['users'], verbs: ['list'] },
        { apiGroups: [''], resources: ['namespaces'], verbs: ['get'] },
        { apiGroups: ['management.cattle.io'], resources: ['projectroletemplatebindings'], verbs: ['list'] },
      ],
    },
    installationsBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'ClusterRoleBinding',
      metadata:   { name: EXT_API_INSTALLATIONS, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: EXT_API_INSTALLATIONS },
      subjects,
    },
    // The cluster's settings, one ConfigMap by name: where Jira and Confluence are. Nothing else in dev-system: since
    // multi-user R2 (P2.15, S18) a person's tokens are read from their own namespace by name (dev-api's
    // person-namespace.mjs grants that there), and this account cannot list the Secrets here, nor read one. ensureRules
    // is version-ordered, so a tab from before R2 does not put the old `list` back.
    role: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'Role',
      metadata:   { namespace, name, labels },
      rules:      [{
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
                // Whether git and gh refuse a workspace command with no proof (multi-user P1.6b): `report` answers and
                // counts it on /system/credentials, `enforce` refuses. The release's mode; a page load never puts a
                // stronger one set here by hand back. Either way by hand: EXT_API_GITHUB_PROOF_SET's annotation,
                // which reaches the pod as DEV_CRED_GITHUB_PROOF_SET ('' when it is not set) and wins.
                { name: 'DEV_CRED_GITHUB_PROOF', value: EXT_API_GITHUB_PROOF },
                { name: 'DEV_CRED_GITHUB_PROOF_SET', valueFrom: { fieldRef: { fieldPath: `metadata.annotations['${ EXT_API_GITHUB_PROOF_SET }']` } } },
              ],
              volumeMounts: [
                { name: 'seed', mountPath: '/seed', readOnly: true },
                { name: 'github-store', mountPath: EXT_API_STORE_MOUNT },
                { name: 'proof-key', mountPath: PROOF_KEY_MOUNT, readOnly: true },
                // Each person's home (multi-user phase 2, plan 0.3 item 4), at the path dev-api mounts it on too:
                // a person who joined after the first one keeps their GitHub store there, as their record says.
                { name: 'users', mountPath: NODE_USERS_MOUNT },
              ],
              readinessProbe: { httpGet: { path: '/', port: EXT_API_PORT }, ...SERVICE_READINESS[EXT_API_NAME] },
            }],
            volumes: [
              { name: 'seed', configMap: { name } },
              { name: 'github-store', hostPath: { path: `${ workspacesHostPath }/.github-store`, type: 'DirectoryOrCreate' } },
              // The command proof's key (multi-user P1.6a), which dev-api makes at its start. Optional, so this pod
              // starts before it exists, and refuses every proof until the kubelet fills the mount (within a minute).
              { name: 'proof-key', secret: { secretName: PROOF_KEY_SECRET, optional: true, defaultMode: 0o400 } },
              { name: 'users', hostPath: { path: usersHostPath, type: 'DirectoryOrCreate' } },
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
