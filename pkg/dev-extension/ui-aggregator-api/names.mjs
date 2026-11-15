// What ui-aggregator-api is called, in one place, for the three things that must agree on it: the
// page that installs its objects (ui-aggregator-install.mjs), the page's client that calls it
// (ui-aggregator.ts), and the module in dev-api's process that serves it (aggregator.mjs). A plain
// module with no imports, so webpack and dev-api's bundler (scripts/server-bundle.mjs, which inlines
// it) both take it as it is; its top-level names land in dev-api's scope, which is why they all start
// with UI_AGG_.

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

/** The Service, the roles and the TLS Secret's prefix. */
export const UI_AGG_NAME = 'ui-aggregator-api';
export const UI_AGG_NAMESPACE = 'dev-system';

/**
 * The Service's port, which the APIService names, and the port dev-api's process listens on for it.
 * 8443 is not declared on dev-api's Deployment: the page creates that Deployment once and never
 * rewrites it, and a Service may target a port by number whether or not a container declares it.
 */
export const UI_AGG_SERVICE_PORT = 443;
export const UI_AGG_PORT = 8443;

/** The CA and serving certificate, kept by dev-api in a Secret it writes (serving-cert.mjs). */
export const UI_AGG_TLS_SECRET = 'ui-aggregator-api-tls';

/** The one resource C1 serves: who the caller is, as the apiserver's front proxy says. */
export const UI_AGG_WHOAMI = 'whoami';
export const UI_AGG_WHOAMI_KIND = 'WhoAmI';

/** The ClusterRole (and binding) that lets every authenticated caller ask whoami. */
export const UI_AGG_CALLERS = 'ui-aggregator-api-whoami';

/** dev-api's own route for the module's state: what the page reads before it creates the APIService. */
export const UI_AGG_STATUS_PATH = '/system/ui-aggregator-api';
