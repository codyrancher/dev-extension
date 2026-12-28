// What setup creates (P2's R22): the consent card's six items, each with the objects it is, kind and name, built from
// the installers' own object builders and names, so the card cannot drift from what setup makes. A test compares
// this list with the installers' sources, and the P2 run compares it with a read-only listing of a fresh Rancher
// after setup (scratchpad compare-objects.mjs).
//
// Objects a cluster makes by itself are not listed: a namespace's `default` ServiceAccount and `kube-root-ca.crt`,
// the pods and ReplicaSets of each Deployment, and the APIService Kubernetes registers for a CRD's group.
//
// Plain JavaScript; imports only other plain modules.
import { uiAggregatorObjects, workbenchAccessObjects } from './ui-aggregator-install.mjs';
import { extApiObjects, EXT_API_NAME } from './ext-api-install.mjs';
import { UI_AGG_NAME, UI_AGG_TLS_SECRET } from './ui-aggregator-api/names.mjs';
import { nodeFolders, NODE_WORKSPACES } from './node-folders.mjs';
import { INSTALL_IMAGE_SIZES } from './install-messages.mjs';
import { SHARED_BROWSER_USE } from './browser-session.mjs';

export const INSTALL_NS = 'dev-system';
export const INSTALL_AGENT_NS = 'dev-agents';

/** The Apps Dev makes (apps.ts's ensureDefaultApp), by name: the workspace and tool templates. */
export const INSTALL_APPS = [
  'dashboard-preview', 'dev-browser', 'lab-vpn', 'lte-dev-server', 'lte-e2e', 'lte-extension-live', 'lte-firefox', 'lte-rancher', 'lte-storybook', 'lte-workspace', 'rancher-dev', 'rancher-master', 'rancher-share', 'rancher-single',
];

/** The hostPath folders on the node (agent.ts, api.ts's github-browser, lte.ts's workspaces), under the names this cluster uses. */
export const installFolders = () => nodeFolders();

const CLUSTER_SCOPED_KINDS = new Set(['APIService', 'RoleTemplate', 'ValidatingAdmissionPolicy', 'ValidatingAdmissionPolicyBinding']);
const obj = (kind, name, namespace = '') => ({ kind, name, namespace });
const fromBuilder = (objects, ns) => Object.entries(objects)
  .filter(([key, v]) => key !== 'labels' && v)
  .map(([, v]) => (typeof v === 'function' ? v('') : v))
  .filter((b) => b?.kind && b?.metadata?.name)
  .map((b) => obj(b.kind, b.metadata.name, b.kind.startsWith('Cluster') || CLUSTER_SCOPED_KINDS.has(b.kind) ? '' : (b.metadata.namespace || ns)));

/** The six items of the consent card, in its order, with their objects. */
export function installCreates() {
  const agg = fromBuilder(uiAggregatorObjects({ namespace: INSTALL_NS }), INSTALL_NS);
  const ext = fromBuilder(extApiObjects({ namespace: INSTALL_NS, workspacesHostPath: NODE_WORKSPACES }), INSTALL_NS);

  return [
    {
      id:      'agent',
      title:   'An agent pod for each person, while they use it',
      text:    'Where each person\'s coding agents run, with that person\'s own access. Each person also gets a Rancher project named Workbench: <their name>. An administrator\'s agent pod also has full control of this cluster, so anyone who can open a shell in it can do anything here.',
      objects: [
        obj('Namespace', INSTALL_AGENT_NS), obj('Deployment', 'agent', INSTALL_AGENT_NS), obj('ServiceAccount', 'agent', INSTALL_AGENT_NS), obj('ConfigMap', 'agent', INSTALL_AGENT_NS),
        obj('Service', 'agents-api', INSTALL_AGENT_NS), obj('LimitRange', 'agent', INSTALL_AGENT_NS), obj('ClusterRoleBinding', 'dev-agents-cluster-admin'),
        obj('Namespace', 'dev-u-<each person>'), obj('Deployment', 'agent', 'dev-u-<each person>'),
      ],
    },
    {
      id:      'api',
      title:   'An API that Rancher serves for Workbench',
      text:    'Carries what you do in Workbench to the cluster as you. If it stops answering, namespaces on this cluster can\'t finish deleting until it answers again or Workbench is removed.',
      objects: [...agg, obj('ConfigMap', UI_AGG_NAME, INSTALL_NS), obj('Secret', UI_AGG_TLS_SECRET, INSTALL_NS)],
    },
    {
      id:      'services',
      title:   'Workbench\'s API and the external services API',
      // The image four of setup's rows wait on, named with its size beside the browser's (lap 3b: 11 minutes over 8 Mbit/s).
      text:    `Workspaces, notes and live updates, and the calls to GitHub, Jira and Confluence. Workbench's API also reads how busy this Rancher's nodes are. When they are full, it has new work wait and slows the largest workspaces until there is room. These, the API above and the agent pod run on node:24, a ${ INSTALL_IMAGE_SIZES['node:24'] } download.`,
      objects: [
        obj('Namespace', INSTALL_NS),
        obj('Deployment', 'dev-api', INSTALL_NS), obj('Service', 'dev-api', INSTALL_NS), obj('ServiceAccount', 'dev-api', INSTALL_NS), obj('ConfigMap', 'dev-api', INSTALL_NS),
        obj('Role', 'dev-api', INSTALL_NS), obj('RoleBinding', 'dev-api', INSTALL_NS), obj('Lease', 'dev-api-holder', INSTALL_NS),
        obj('Role', 'dev-api', 'cattle-ui-plugin-system'), obj('RoleBinding', 'dev-api', 'cattle-ui-plugin-system'),
        obj('ClusterRole', 'dev-api'), obj('ClusterRoleBinding', 'dev-api'), obj('ClusterRoleBinding', 'dev-api-edit'),
        obj('ConfigMap', 'dev-workspaces', INSTALL_NS), obj('ConfigMap', 'dev-prefs-<each person>', INSTALL_NS),
        obj('Secret', 'claude-credentials', INSTALL_NS), obj('Role', 'claude-credentials', INSTALL_NS),
        ...ext, obj('ConfigMap', EXT_API_NAME, INSTALL_NS),
      ],
    },
    {
      id:      'types',
      title:   'Workspace types and templates',
      // Named as Rancher shows them (the fresh-install test, N6): Apps Plus appeared in the side menu after setup, and
      // nothing had said it was Workbench's.
      text:    `What workspaces, tools and test Ranchers are made from: two Kubernetes types and ${ INSTALL_APPS.length } templates. Rancher's side menu lists them as Apps Plus, where you can read or change them, and its App builder makes a template from resources you pick.`,
      objects: [obj('CustomResourceDefinition', 'apps.appsplus.io'), obj('CustomResourceDefinition', 'appinstances.appsplus.io'), ...INSTALL_APPS.map((name) => obj('App', name))],
    },
    {
      id:      'browser',
      title:   'A shared browser',
      text:    `Agents drive it to ${ SHARED_BROWSER_USE }. A ${ INSTALL_IMAGE_SIZES['lscr.io/linuxserver/chromium'] } download.`,
      objects: [obj('Deployment', 'github-browser', INSTALL_NS), obj('Service', 'github-browser', INSTALL_NS), obj('ConfigMap', 'github-browser-services', INSTALL_NS)],
    },
    {
      id:      'folders',
      title:   'Folders on the node',
      text:    'Conversations and checkouts are kept under /var/lib/rancher, so they survive restarts.',
      objects: installFolders().map((p) => obj('hostPath', p)),
    },
  ];
}

/** Every object, flat, as `Kind namespace/name` (or `Kind name`), for comparing with a listing. */
export function installObjectKeys(items = installCreates()) {
  return items.flatMap((i) => i.objects).filter((o) => o.kind !== 'hostPath').map((o) => `${ o.kind } ${ o.namespace ? `${ o.namespace }/` : '' }${ o.name }`);
}

/** An item's objects as the card's mono line: "dev-agents: Deployment agent, …; ClusterRoleBinding …". */
export function installObjectLine(item) {
  const groups = new Map();

  for (const o of item.objects) {
    const where = o.kind === 'hostPath' ? 'on the node' : (o.namespace || 'cluster-wide');

    groups.set(where, [...(groups.get(where) || []), o.kind === 'hostPath' ? o.name : `${ o.kind } ${ o.name }`]);
  }

  return [...groups.entries()].map(([where, list]) => `${ where }: ${ list.join(', ') }`).join('; ');
}

/** "Copy the list of what's created": the six titles with their object names, as plain text for an approver. */
export function installCreatesText(items = installCreates()) {
  return ['Setting up Workbench on this Rancher creates:', '', ...items.map((i) => `- ${ i.title }. ${ i.text }\n  ${ installObjectLine(i) }`)].join('\n');
}

/** The rows of setup (design 1.4) and the consent items each covers (R10: every item has a row). */
export const INSTALL_ROW_COVERS = {
  cluster: [], rbac: [], extApi: ['services'], devApi: ['services'], uiAgg: ['api'], apps: ['types'], agent: ['agent', 'folders'], browser: ['browser'],
};

/** The Phase 5 (P5.1) multi-user access objects (ClusterRole, RoleTemplates, S28/S29 admission policies). */
export function installAccessObjects(ns = INSTALL_NS) {
  return fromBuilder(workbenchAccessObjects({ namespace: ns }), ns);
}
