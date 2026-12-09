// What ui-aggregator-api is called, in one place, for the three things that must agree on it: the
// page that installs its objects (ui-aggregator-install.mjs), the page's client that calls it
// (ui-aggregator.ts), and the process that serves it (server.mjs and the modules beside it, which
// scripts/gen-ui-aggregator-api.mjs packs). A plain module with no imports, so webpack and the packer
// both take it as it is; the packer inlines it into the server's scope, which is why every name here
// starts with UI_AGG_.

/**
 * The API group the first installations registered, under the domain of the person who started this
 * extension. A cluster that has it registered keeps it until it is moved (pkg/dev-extension/CLAUDE.md,
 * "The API group"); nothing new registers it.
 */
export const UI_AGG_GROUP_FIRST = 'ui.dev-extension.ourhome.dev';

/** The API group a new installation registers: under `.internal`, which nobody can own. */
export const UI_AGG_GROUP_NEUTRAL = 'ui.dev-extension.internal';

/** v1alpha1: every shape here is expected to change while steps C2 onward move calls behind it. */
export const UI_AGG_VERSION = 'v1alpha1';

/**
 * The group in use, spelled here and nowhere else: every other file imports it or is generated from it.
 * The process takes it from its Deployment's `UI_AGG_GROUP` (ui-aggregator-group.mjs, uiAggGroupEnv), and a
 * page from what the cluster has registered once it has asked (install-names.ts). Until then, and in a
 * process whose Deployment names none, the first group: what every installation made before the choice
 * existed registered, so nothing about such a cluster changes. A DNS subdomain with the product's name
 * under it and `ui.` for this one service, so a later CRD group for the product does not have to share a
 * group-version with an APIService. The APIService is named `<version>.<group>`, which the apiserver requires.
 */
export let UI_AGG_GROUP;
export let UI_AGG_GROUP_VERSION;
export let UI_AGG_APISERVICE;

/** Use `group` from here on: a page calls it through ui-aggregator-group.mjs, which tells what spells a path once. */
export function uiAggUseGroup(group) {
  UI_AGG_GROUP = group;
  UI_AGG_GROUP_VERSION = `${ group }/${ UI_AGG_VERSION }`;
  UI_AGG_APISERVICE = `${ UI_AGG_VERSION }.${ group }`;
}

uiAggUseGroup(globalThis.process?.env?.UI_AGG_GROUP === UI_AGG_GROUP_NEUTRAL ? UI_AGG_GROUP_NEUTRAL : UI_AGG_GROUP_FIRST);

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
 * Step C4a's resource: dev-api's write routes, as a `proxy` subresource of `devapis` in dev-system
 * (dev-api-writes.mjs). The object's name is the first segment of the dev-api route (`workspaces`,
 * `conversations`, `my-work`, ...), so a role can grant one area's writes by name; the subresource is
 * called `proxy` because the apiserver treats a `proxy` subresource as long-running, so a write that
 * takes minutes (a workspace's prepare, its delete) is not cut off at the apiserver's 60 s, exactly as
 * dev-api's service proxy is not. Since P1.3 a GET there is any of dev-api's reads, passed through, so the
 * page's reads reach dev-api with the person too.
 */
export const UI_AGG_DEVAPIS = 'devapis';
export const UI_AGG_DEVAPI_KIND = 'DevAPI';
export const UI_AGG_PROXY = 'proxy';

/**
 * The ClusterRole granting the writes, aggregated into Kubernetes' `edit` and `admin`, which already
 * grant `services/proxy`: whoever could reach dev-api's service proxy in dev-system may ask this API to
 * forward the same writes, and no one else. Since P1.3 it grants the reads (`get`) as well, for the same
 * reason; it keeps its name, since a renamed ClusterRole is a new one and the old one would linger.
 */
export const UI_AGG_WRITERS = 'ui-aggregator-api-devapis-writers';

/**
 * Step C4b's resources (kube-writes.mjs): the page's remaining Kubernetes writes, each made as the caller
 * on one kind of object with a body this process builds from a few named fields. Each lives where the
 * object behind it lives, so a role in that namespace grants it, as one grants the object itself:
 *   - `secretstores/<owner>` in dev-system (patch): a person's secret store, `dev-secrets-<owner>`;
 *   - `cloudcredentials/<id>/propagate` in cattle-global-data (patch): whether a cloud credential is
 *     copied into the Rancher instances made from now on, one annotation on Rancher's own Secret;
 *   - `agentcredentials/agent-credential` in dev-agents (update): the Rancher token the agent pod's panes
 *     act with;
 *   - `ranchercredentials` in dev-agents (create): a Rancher instance's agent credential, `rancher-<name>`;
 *   - `installations/<name>`, cluster-scoped as an Apps Plus Installation is (delete): removing one this
 *     product made.
 */
export const UI_AGG_SECRET_STORES = 'secretstores';
export const UI_AGG_CLOUD_CREDENTIALS = 'cloudcredentials';
export const UI_AGG_PROPAGATE = 'propagate';
export const UI_AGG_AGENT_CREDENTIALS = 'agentcredentials';
export const UI_AGG_RANCHER_CREDENTIALS = 'ranchercredentials';
export const UI_AGG_INSTALLATIONS = 'installations';

/**
 * Multi-user P1.7's resource (spec S14): `installationvalues/<name>` in dev-system (update), the values of an
 * Installation that hold a credential, written whole into the Secret `dev-values-<name>` there. The
 * Installation names that Secret by UI_AGG_VALUES_ANNOTATION, and what renders it (render-core.mjs) takes
 * those values from it, so its spec.values, which anyone who may read Installations reads, holds none of them.
 * Only the keys below: the ones S14 names, and a Rancher's `adminPassword`, its bootstrap admin's password
 * (the coordinator's decision, 2026-12-09: it is a credential too).
 */
export const UI_AGG_INSTALLATION_VALUES = 'installationvalues';
export const UI_AGG_VALUES_ANNOTATION = 'dev.rancher.io/values-secret';
export const UI_AGG_VALUES_PREFIX = 'dev-values-';
export const UI_AGG_VALUES_KEYS = ['adminPassword', 'agentToken', 'cloudCredentials', 'githubClientSecret', 'sourceToken'];

/** The namespaces those objects are in, beside dev-system: the agent pod's, and Rancher's cloud credentials'. */
export const UI_AGG_AGENTS_NAMESPACE = 'dev-agents';
export const UI_AGG_CLOUD_NAMESPACE = 'cattle-global-data';

/**
 * The one ClusterRole granting the five (six since P1.7's installationvalues), each with the one verb it serves, aggregated into Kubernetes'
 * `edit` and `admin`, which already grant that verb on the Secrets behind four of them: whoever may
 * change those Secrets in a namespace may ask this API to, and passes the second check as themselves.
 */
export const UI_AGG_KUBE_WRITERS = 'ui-aggregator-api-kube-writers';

/**
 * Step C5's resource: the page's streams, as a `proxy` subresource of `streams` in dev-system
 * (streams.mjs). The object's name is the kind of stream (`hub`, `chat`, `terminal`, `agents`), so a
 * role can grant reading chats and not typing into terminals by name; what follows `proxy` is dev-api's
 * own route for it, the ask still in its path. `proxy` because the apiserver treats a `proxy`
 * subresource as long-running, so a stream open for hours is not cut off at its 60 s.
 */
export const UI_AGG_STREAMS = 'streams';
export const UI_AGG_STREAM_KIND = 'Stream';

/**
 * The ClusterRole granting `get` on streams/proxy (a WebSocket's upgrade is a GET), aggregated into
 * Kubernetes' `edit` and `admin`, which already grant `get` on `services/proxy`: whoever could open the
 * same streams through dev-api's service proxy in dev-system may open them through this, and no one else.
 */
export const UI_AGG_STREAMERS = 'ui-aggregator-api-streams';

/**
 * The extra keys the process may impersonate: what Rancher sends when it impersonates the logged-in
 * user to the local apiserver (read live in C1). The install grants exactly these, and the process
 * refuses an identity carrying any other rather than act as part of it.
 */
export const UI_AGG_FORWARDED_EXTRAS = ['principalid', 'requesthost', 'requesttokenid', 'username'];

/**
 * The field the aggregator adds to a failure dev-api itself answered (C4a). The page falls back to
 * dev-api's service proxy on a 404 or a 503 only when the write never reached dev-api; a 404 or a 503
 * carrying this is dev-api's own answer, and sending the write again by another road could make it
 * twice. Since C4b also on a failure the apiserver answered for a write made as the caller (`apiserver`):
 * a 404 there is the object being gone, not the aggregator being absent, so the page shows it.
 */
export const UI_AGG_ANSWERED_BY = 'answeredBy';

/**
 * The header on a read's failure that dev-api itself answered (P1.3), as UI_AGG_ANSWERED_BY marks the
 * body: a read passed through is the page's to tell apart before it parses anything, and a 404 or a 503
 * without it is this API not being here, which the page reads by dev-api's service proxy instead.
 */
export const UI_AGG_ANSWERED_HEADER = 'x-ui-agg-answered-by';
