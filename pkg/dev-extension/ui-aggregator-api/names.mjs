// What ui-aggregator-api is called, in one place, for the three things that must agree on it: the
// page that installs its objects (ui-aggregator-install.mjs), the page's client that calls it
// (ui-aggregator.ts), and the process that serves it (server.mjs and the modules beside it, which
// scripts/gen-ui-aggregator-api.mjs packs). A plain module with no imports, so webpack and the packer
// both take it as it is; the packer inlines it into the server's scope, which is why every name here
// starts with UI_AGG_.

/**
 * The API group. A DNS subdomain the owner controls (ourhome.dev, the domain this cluster's Rancher
 * is served from), with the product's name under it and `ui.` for this one service, so a later CRD
 * group for the product (`dev-extension.ourhome.dev`) does not have to share a group-version with an
 * APIService. Nothing on the cluster used it when it was chosen: not in `/apis`, and no APIService
 * names it. Not under cattle.io or rancher.io, which are Rancher's to add groups to.
 */
export const UI_AGG_GROUP = 'ui.dev-extension.ourhome.dev';

/** v1alpha1: every shape here is expected to change while steps C2 onward move calls behind it. */
export const UI_AGG_VERSION = 'v1alpha1';
export const UI_AGG_GROUP_VERSION = `${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;

/** The APIService is named `<version>.<group>`, which the apiserver requires. */
export const UI_AGG_APISERVICE = `${ UI_AGG_VERSION }.${ UI_AGG_GROUP }`;

/** The Deployment, its ServiceAccount, its source ConfigMap, the Service, the roles. */
export const UI_AGG_NAME = 'ui-aggregator-api';
export const UI_AGG_NAMESPACE = 'dev-system';

/** The Service's port, which the APIService names, and the container's, where it serves HTTPS. */
export const UI_AGG_SERVICE_PORT = 443;
export const UI_AGG_PORT = 8443;

/**
 * The two paths answered without the front proxy's certificate: the kubelet's readiness probe, and the
 * state the page reads through the apiserver's service proxy before it creates the APIService. Neither
 * carries anything secret (the CA's certificate is public); every other path needs the front proxy.
 */
export const UI_AGG_READY_PATH = '/readyz';
export const UI_AGG_STATE_PATH = '/status';

/** The CA and serving certificate, kept by the process in a Secret it writes (serving-cert.mjs). */
export const UI_AGG_TLS_SECRET = 'ui-aggregator-api-tls';

/** The one resource C1 serves: who the caller is, as the apiserver's front proxy says. */
export const UI_AGG_WHOAMI = 'whoami';
export const UI_AGG_WHOAMI_KIND = 'WhoAmI';

/** The ClusterRole (and binding) that lets every authenticated caller ask whoami. */
export const UI_AGG_CALLERS = 'ui-aggregator-api-whoami';

/**
 * Step C2's resource: a workspace, which served only its scale subresource until C3 made it readable
 * (below). A workspace called `x`
 * lives in the namespace `dev-x`, and its Deployment has the namespace's name, which is how both the
 * page (api.ts, workspaceNamespace) and dev-api have always found it.
 */
export const UI_AGG_WORKSPACES = 'workspaces';
export const UI_AGG_WORKSPACE_KIND = 'Workspace';
export const UI_AGG_SCALE = 'scale';
export const UI_AGG_WORKSPACE_PREFIX = 'dev-';

/**
 * The ClusterRole granting `get`, `patch` and `update` on workspaces/scale. It is aggregated into
 * Kubernetes' `admin` and `edit` roles, so whoever may scale a namespace's Deployments may also ask
 * this API to, and the two authorizations the apiserver makes (the subresource, then the Deployment's
 * own scale as the caller) agree about who that is.
 */
export const UI_AGG_SCALERS = 'ui-aggregator-api-workspace-scale';

/**
 * Step C3's reads (workspace-reads.mjs): `workspaces` gains get and list, answered from dev-api's
 * workspace list, and `workspacestatuses` is every workspace's status as dev-api derives it. Both in
 * the workspace's own namespace, as the scale is.
 */
export const UI_AGG_STATUSES = 'workspacestatuses';
export const UI_AGG_STATUS_KIND = 'WorkspaceStatus';

/**
 * The ClusterRole granting `get` and `list` on both, aggregated into Kubernetes' `view`, `edit` and
 * `admin`, as every read-only resource the cluster ships is: whoever may read a workspace's namespace
 * may read its row and status, and a cluster-wide `view` may list them all, which is what the page asks.
 */
export const UI_AGG_READERS = 'ui-aggregator-api-workspace-readers';

/**
 * The extra keys the process may impersonate: what Rancher sends when it impersonates the logged-in
 * user to the local apiserver (read live in C1). The install grants exactly these, and the process
 * refuses an identity carrying any other rather than act as part of it.
 */
export const UI_AGG_FORWARDED_EXTRAS = ['principalid', 'requesthost', 'requesttokenid', 'username'];
