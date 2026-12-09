// What ui-aggregator-api answers, given who is asking: its discovery documents and whoami. Pure, so
// the tests read the documents without a socket; aggregator.mjs writes them to the wire. A workspace's
// scale (C2) is listed here and answered by workspace-scale.mjs, since answering it means a call to
// the apiserver as the caller; the workspaces and their statuses (C3) are listed here and answered by
// workspace-reads.mjs, since answering them means a call to dev-api; C4b's writes are listed here and
// answered by kube-writes.mjs, as the caller.
//
// Discovery, as the apiserver's aggregator reads it (kube-aggregator, handler_discovery.go and
// remote_available_controller.go, read against Kubernetes master when this was written):
//
//   - It asks `/apis` for the aggregated document (apidiscovery.k8s.io/v2) as system:kube-aggregator.
//     This answers that with 406, which the aggregator takes as "not served" and falls back to the
//     per-version document below, converting it itself. One document to get right instead of two:
//     a v2 document with a mistake in it would mark the group stale, where the fallback is the path
//     every older aggregated server has always taken.
//   - It asks `/apis/<group>/<version>` for the APIResourceList, and its availability check asks the
//     same path as system:kube-aggregator in system:masters, with the front proxy's certificate,
//     every 30 seconds; anything but a 2xx marks the APIService unavailable. So discovery answers any
//     caller the front proxy vouches for, and nothing else.
//   - `/apis/<group>` is served from the APIService objects by the apiserver itself; it is answered
//     here too, as the library does, for a caller that asks this server directly.
//
// The resource, `whoami`, is cluster-scoped and has one object: the caller. A GET of the collection is
// what the apiserver authorizes as `list whoami.<group>` (it has no name), and it answers a WhoAmI,
// shaped like authentication.k8s.io's SelfSubjectReview (`status.userInfo`), or a Table when kubectl
// asks for one, so `kubectl get whoami` prints the caller rather than an error.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_WHOAMI, UI_AGG_WHOAMI_KIND, UI_AGG_WORKSPACES, UI_AGG_WORKSPACE_KIND, UI_AGG_SCALE, UI_AGG_STATUSES, UI_AGG_STATUS_KIND,
  UI_AGG_DEVAPIS, UI_AGG_DEVAPI_KIND, UI_AGG_PROXY,
  UI_AGG_SECRET_STORES, UI_AGG_CLOUD_CREDENTIALS, UI_AGG_PROPAGATE, UI_AGG_AGENT_CREDENTIALS, UI_AGG_RANCHER_CREDENTIALS, UI_AGG_INSTALLATIONS,
  UI_AGG_INSTALLATION_VALUES, UI_AGG_STREAMS, UI_AGG_STREAM_KIND,
} from './names.mjs';
import { uiAggRefusalMessage } from './front-proxy.mjs';

/** A Kubernetes Status, which is what every client of an API expects a failure to be. */
export function uiAggStatus(code, reason, message) {
  return {
    kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Failure', message, reason, code,
  };
}

const UI_AGG_GV = { groupVersion: UI_AGG_GROUP_VERSION, version: UI_AGG_VERSION };

/** `/apis/<group>`. */
export function uiAggGroupDocument() {
  return {
    kind: 'APIGroup', apiVersion: 'v1', name: UI_AGG_GROUP, versions: [UI_AGG_GV], preferredVersion: UI_AGG_GV,
  };
}

/**
 * `/apis/<group>/<version>`, which is what `kubectl api-resources` lists the group from.
 *
 * Since C2, `workspaces` and its `scale` subresource (workspace-scale.mjs). The subresource is listed
 * exactly as the apiserver lists `deployments/scale` (an autoscaling/v1 Scale; get, patch, update), so
 * client-go's scale client finds it. The parent must be listed with its kind: a subresource whose
 * parent is missing becomes, in the aggregated discovery document the apiserver builds from this
 * list, a parent with no kind, which client-go reports as a failed group version, and a failed group
 * version is what stalls namespace deletion (the plan's Step C).
 *
 * Since C3, `workspaces` and `workspacestatuses` say `get` and `list`, because they answer both
 * (workspace-reads.mjs), and nothing else. The controllers that sweep "everything" choose what to
 * sweep from these verbs, and none of them is invited: the namespace controller deletes only what
 * says `delete`, the garbage collector watches only what says `delete`, `list` and `watch`, and quota
 * only what says `create`, `list`, `watch` and `delete` (client-go's FilterSupportedVerbs, as each
 * controller calls it). So a dev-api that is down fails a person's read with a 503 and never a
 * controller's, and this list itself is static: it answers whatever dev-api is doing, so discovery,
 * and with it namespace deletion, never depends on dev-api.
 *
 * Since C4a, `devapis` and its `proxy` subresource (dev-api-writes.mjs), listed as the apiserver lists
 * `services/proxy` (create, delete, patch, update; and since P1.3 get, when reads are passed too). The
 * parent has its kind and no verbs, as `workspaces` had in C2, for the same reason: listed so the
 * subresource has a parent, and asking nothing of the sweeping controllers. The subresource asks
 * nothing of them either, even read as a resource: the garbage collector and quota need `list` and
 * `watch`, and the namespace controller, which picks what says `delete`, then calls only
 * `deletecollection` or `list` on it, and it says neither (namespaced_resources_deleter.go, as
 * remembered: an operation the discovery verbs lack is marked unsupported and not tried).
 *
 * Since C4b, the five writes made as the caller (kube-writes.mjs), each with its one verb: `secretstores`
 * and `cloudcredentials/propagate` patch (the latter under a verbless parent, as `workspaces/scale` is),
 * `agentcredentials` update, `ranchercredentials` create, and `installations` delete. None says `list`
 * or `watch`, so none is anything the sweeping controllers ask for: the garbage collector and quota
 * need both, and the namespace controller, which picks what says `delete`, picks only namespaced
 * resources, and `installations` is cluster-scoped, as an Apps Plus Installation is. Since multi-user P1.7 a
 * sixth, `installationvalues` update, namespaced and with neither verb either.
 *
 * Since C5, `streams` and its `proxy` subresource (streams.mjs), listed as `devapis` and its proxy are:
 * the parent with its kind and no verbs, the subresource with `get` alone, since a stream is opened
 * with a GET (a WebSocket's upgrade or an event stream) and nothing else is served there. `get` on a
 * subresource is nothing a sweeping controller asks for: they pick resources by list, watch and delete.
 */
export function uiAggResourceList() {
  return {
    kind:         'APIResourceList',
    apiVersion:   'v1',
    groupVersion: UI_AGG_GROUP_VERSION,
    resources:    [
      {
        name: UI_AGG_WHOAMI, singularName: UI_AGG_WHOAMI, namespaced: false, kind: UI_AGG_WHOAMI_KIND, verbs: ['get', 'list'],
      },
      {
        name: UI_AGG_WORKSPACES, singularName: 'workspace', namespaced: true, kind: UI_AGG_WORKSPACE_KIND, verbs: ['get', 'list'],
      },
      {
        name: `${ UI_AGG_WORKSPACES }/${ UI_AGG_SCALE }`, singularName: '', namespaced: true, group: 'autoscaling', version: 'v1', kind: 'Scale', verbs: ['get', 'patch', 'update'],
      },
      {
        name: UI_AGG_STATUSES, singularName: 'workspacestatus', namespaced: true, kind: UI_AGG_STATUS_KIND, verbs: ['get', 'list'],
      },
      {
        name: UI_AGG_DEVAPIS, singularName: 'devapi', namespaced: true, kind: UI_AGG_DEVAPI_KIND, verbs: [],
      },
      {
        name: `${ UI_AGG_DEVAPIS }/${ UI_AGG_PROXY }`, singularName: '', namespaced: true, kind: `${ UI_AGG_DEVAPI_KIND }ProxyOptions`, verbs: ['create', 'delete', 'get', 'patch', 'update'],
      },
      {
        name: UI_AGG_SECRET_STORES, singularName: 'secretstore', namespaced: true, kind: 'SecretStore', verbs: ['patch'],
      },
      {
        name: UI_AGG_CLOUD_CREDENTIALS, singularName: 'cloudcredential', namespaced: true, kind: 'CloudCredential', verbs: [],
      },
      {
        name: `${ UI_AGG_CLOUD_CREDENTIALS }/${ UI_AGG_PROPAGATE }`, singularName: '', namespaced: true, kind: 'CloudCredentialPropagation', verbs: ['patch'],
      },
      {
        name: UI_AGG_AGENT_CREDENTIALS, singularName: 'agentcredential', namespaced: true, kind: 'AgentCredential', verbs: ['update'],
      },
      {
        name: UI_AGG_RANCHER_CREDENTIALS, singularName: 'ranchercredential', namespaced: true, kind: 'RancherCredential', verbs: ['create'],
      },
      {
        name: UI_AGG_INSTALLATIONS, singularName: 'installation', namespaced: false, kind: 'Installation', verbs: ['delete'],
      },
      {
        name: UI_AGG_INSTALLATION_VALUES, singularName: 'installationvalue', namespaced: true, kind: 'InstallationValues', verbs: ['update'],
      },
      {
        name: UI_AGG_STREAMS, singularName: 'stream', namespaced: true, kind: UI_AGG_STREAM_KIND, verbs: [],
      },
      {
        name: `${ UI_AGG_STREAMS }/${ UI_AGG_PROXY }`, singularName: '', namespaced: true, kind: `${ UI_AGG_STREAM_KIND }ProxyOptions`, verbs: ['get'],
      },
    ],
  };
}

/** The caller, as the front proxy named them. */
export function uiAggWhoAmI(user, frontProxy) {
  return {
    kind:       UI_AGG_WHOAMI_KIND,
    apiVersion: UI_AGG_GROUP_VERSION,
    metadata:   { name: user.username },
    status:     { userInfo: user, frontProxy },
  };
}

/** The same, as the meta.k8s.io Table kubectl asks for when it prints. */
function uiAggWhoAmITable(doc) {
  const column = (name, description) => ({
    name, type: 'string', format: '', description, priority: 0,
  });
  const { username, groups } = doc.status.userInfo;

  return {
    kind:              'Table',
    apiVersion:        'meta.k8s.io/v1',
    metadata:          {},
    columnDefinitions: [column('Username', 'Who the apiserver says is asking.'), column('Groups', 'Their groups.')],
    rows:              [{ cells: [username, groups.join(',')], object: { kind: 'PartialObjectMetadata', apiVersion: 'meta.k8s.io/v1', metadata: { name: username } } }],
  };
}

/**
 * The answer to one request: `{ status, body }`.
 *
 * `identity` is front-proxy.mjs's verdict; a refusal is a 401 whatever was asked, discovery included.
 * `accept` is the Accept header; `query` the URL's search parameters.
 */
export function uiAggAnswer({
  method, path, query, accept = '', identity,
}) {
  if (!identity?.user) {
    return { status: 401, body: uiAggStatus(401, 'Unauthorized', uiAggRefusalMessage(identity?.refused || 'no-certificate')) };
  }
  const at = String(path || '/').replace(/\/+$/, '') || '/';
  const base = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
  const known = ['/apis', `/apis/${ UI_AGG_GROUP }`, base, `${ base }/${ UI_AGG_WHOAMI }`];

  if (!known.includes(at)) {
    return { status: 404, body: uiAggStatus(404, 'NotFound', `${ at } is not served by ${ UI_AGG_GROUP_VERSION }`) };
  }
  if (method !== 'GET' || (at === known[3] && ['1', 'true'].includes(query?.get?.('watch') || ''))) {
    return { status: 405, body: uiAggStatus(405, 'MethodNotAllowed', `${ method }${ method === 'GET' ? ' (watch)' : '' } is not supported on ${ at }`) };
  }
  if (at === '/apis') {
    // The aggregated form is refused so the aggregator reads the per-version document (see above).
    if (/apidiscovery\.k8s\.io|as=APIGroupDiscoveryList/.test(accept)) {
      return { status: 406, body: uiAggStatus(406, 'NotAcceptable', 'aggregated discovery is not served; read /apis/<group>/<version>') };
    }

    return { status: 200, body: { kind: 'APIGroupList', apiVersion: 'v1', groups: [uiAggGroupDocument()] } };
  }
  if (at === known[1]) {
    return { status: 200, body: uiAggGroupDocument() };
  }
  if (at === base) {
    return { status: 200, body: uiAggResourceList() };
  }
  const doc = uiAggWhoAmI(identity.user, identity.frontProxy);

  return { status: 200, body: /as=Table/.test(accept) ? uiAggWhoAmITable(doc) : doc };
}
