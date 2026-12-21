// Rancher's stand-in cluster id for a product that has no cluster of its own.
export const BLANK_CLUSTER = '_';

/**
 * The Dev product: the Claude Harness, rebuilt on Kubernetes.
 *
 * A second product in the same extension rather than more pages in the first one, because the
 * two have nothing to do with each other: `devextension` exists to prove the live-reload loop
 * works, this one is a tool with its own nav. Its routes follow the same
 * `/{product}/c/:cluster/` shape and the same BLANK_CLUSTER param, since it owns no cluster
 * either.
 *
 * The thing this product manages is a workspace, not a project. The harness calls it a
 * project, but Rancher already means something specific by that word - a group of namespaces
 * inside a cluster, with its own members and quotas - and it means it in the very nav this
 * product sits next to. So the harness's word is dropped at the border rather than carried
 * in and left to collide.
 */
export const DEV_PRODUCT = 'dev';

export const WORKSPACES_PAGE = 'workspaces';
export const MY_WORK_PAGE = 'my-work';
export const TOOLS_PAGE = 'tools';
export const SETTINGS_PAGE = 'settings';
export const AGENTS_PAGE = 'automations';
export const SKILLS_PAGE = 'skills';
export const STRATA_PAGE = 'strata';
export const STRATA_NOTE_PAGE = 'strata/note';
export const STRATA_LABEL_PAGE = 'strata/label';
export const RELEASES_PAGE = 'releases';

/** The product's own page template, which every page below is a child of. */
export const DEV_SHELL_ROUTE = `${ DEV_PRODUCT }-c-cluster`;

export const WORKSPACES_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ WORKSPACES_PAGE }`;
export const WORKSPACE_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ WORKSPACES_PAGE }-workspace`;
// A machine workspace's page (designs/machines, MachineWorkspace.vue), at the path dev-api answers as its address
// (machines-api.ts, machineWorkspacePath). Named under the Workspaces page's route, which lights Workspaces in the nav.
export const MACHINE_WORKSPACES_PAGE = 'machine-workspaces';
export const MACHINE_WORKSPACE_ROUTE = `${ WORKSPACES_ROUTE }-machine`;
export const MY_WORK_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ MY_WORK_PAGE }`;
export const TOOLS_ROUTE = `${ DEV_PRODUCT }-c-cluster-tools`;
export const SETTINGS_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ SETTINGS_PAGE }`;
export const AGENTS_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ AGENTS_PAGE }`;
export const SKILLS_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ SKILLS_PAGE }`;
// Strata's three pages. The note and label routes are named under the list's, which is what
// lights the Notes entry on all three (DevDestinations.isActive).
export const STRATA_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ STRATA_PAGE }`;
export const STRATA_NOTE_ROUTE = `${ STRATA_ROUTE }-note`;
export const STRATA_LABEL_ROUTE = `${ STRATA_ROUTE }-label`;
// The Releases page, shown only on a cluster whose settings name the release planning page.
export const RELEASES_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ RELEASES_PAGE }`;
export const AGENT_EDIT_PAGE = 'automations/edit';
export const AGENT_EDIT_ROUTE = `${ DEV_PRODUCT }-c-cluster-agent-edit`;
// ── My Work: the landing route (pages/Home.vue) ──
// Where pressing Dev arrives. It draws nothing of its own: it decides between the setup page, My Work
// and the last workspace, and replaces itself with the answer.
export const HOME_PAGE = 'home';
export const HOME_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ HOME_PAGE }`;
// ── end My Work landing route ──
// ── onboarding: the setup page (pages/Setup.vue) ──
export const SETUP_PAGE = 'setup';
export const SETUP_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ SETUP_PAGE }`;
// ── end onboarding ──
// ── live hooks: /hooks manager & catch-all child route (components/HookPageHost.vue) ──
export const HOOKS_PAGE = 'hooks';
export const HOOKS_ROUTE = `${ DEV_PRODUCT }-c-cluster-${ HOOKS_PAGE }`;
export const HOOK_CATCHALL_ROUTE = `${ DEV_PRODUCT }-c-cluster-hook-page`;

/**
 * The pod this dashboard is served from, which is what the global terminal attaches to.
 *
 * Read out of the URL rather than written down. There can be several of these pods - barn
 * makes one per named extension - and each is reached through a Service of its own, so a
 * constant here would be the name of whichever one happened to be first and every other copy
 * would open a terminal in the wrong pod.
 *
 * The browser is always on the apiserver's service proxy:
 *
 *   /k8s/clusters/<cluster>/api/v1/namespaces/<ns>/services/http:<service>:8005/proxy/...
 *
 * and <ns>/<service> is exactly the pair this needs, because barn names the Deployment, the
 * Service and the pod's `app` label the same thing.
 *
 * The fallback is for a build served any other way - a plain `yarn dev` against a Rancher, on
 * somebody's laptop - where there is no pod to attach to and the terminal cannot work anyway.
 */
function servedFrom(): { namespace: string; service: string; pod: boolean } {
  const match = window.location.pathname.match(
    /\/api\/v1\/namespaces\/([^/]+)\/services\/[^:/]+:([^:/]+):\d+\/proxy/
  );

  return match ? { namespace: match[1], service: match[2], pod: true } : { namespace: 'barn', service: 'barn-dev-extension', pod: false };
}

const SERVED_FROM = servedFrom();

export const DEV_POD_NAMESPACE = SERVED_FROM.namespace;
/**
 * Whether this page is served by a dev pod at all. Installed as a Rancher UI extension it is not:
 * there is no pod for a global terminal to run in, and `barn` above is a name, not a namespace.
 */
export const DEV_POD_SERVED = SERVED_FROM.pod;

// ── Apps Plus, where templates live ─────────────────────────────────────────────────────────
//
// Steve type ids for Apps Plus's two kinds. A template here is an App and a workspace is an
// Installation (an AppInstance) of one; see apps.ts for why nothing here renders a template
// itself any more.
export const APP = 'appsplus.io.app';
export const APP_INSTANCE = 'appsplus.io.appinstance';

/** The App a fresh Rancher gets, and the one My Work starts fixes in. */
export const DEFAULT_APP = 'rancher-dev';

/**
 * What an App has to say to be a workspace app - the dev tools, pointed at a Rancher - and so
 * to get a section in the sidebar and a place in the create page's picker. Everything else in
 * Apps Plus (a build to share, a browser) is infrastructure a workspace uses, listed where it is
 * used and not as a column of its own.
 */
export const APP_KIND_LABEL = 'dev.rancher.io/kind';
export const APP_KIND_WORKSPACE = 'workspace';

/** Apps this product used to seed under another name; their workspaces are still workspaces. */
export const LEGACY_WORKSPACE_APPS = ['rancher-workspace'];

/**
 * The labels a workspace's objects carry. On the Installation they are what marks it as a
 * workspace of this product rather than any other Installation; on the namespace, Deployment
 * and Service an App renders, they are how the list finds a workspace's parts without knowing
 * what the App made.
 */
export const LABEL_WORKSPACE = 'dev.rancher.io/workspace';
export const LABEL_APP = 'dev.rancher.io/app';
export const LABEL_CLUSTER = 'dev.rancher.io/cluster';
/** On an Installation: `developer`, `reviewer` or `other`, overriding the role its name implies. */
export const LABEL_ROLE = 'dev.rancher.io/role';
/**
 * On an Installation: whose workspace it is, as dev-api names a person: canonical, `local---<id>`
 * (api.ts currentOwner; multi-user P2.3's `owners` rewrote older labels).
 *
 * Written when the workspace is made, because that is the only moment anything knows: the
 * browser making it is signed in, and nothing afterwards can tell. It is what lets the
 * in-cluster API answer an agent's call as that person, with the tokens in their own store
 * (`dev-u-<id>/secrets`) - see `whoami` and `ownerOfCaller` in dev-api.
 */
export const LABEL_OWNER = 'dev.rancher.io/owner';

/**
 * How to reach what a workspace serves, on its namespace, because the namespace is the one
 * object every workspace has and the list already reads. An App writes them from its values;
 * a workspace made by an App that does not is reached on 8005 over http, which is what a
 * rancher/dashboard dev server is.
 */
export const WORKSPACE_PORT_ANNOTATION = 'dev.rancher.io/port';
// A human label for a workspace beyond its name: the issue or PR title an action was started
// from, so a list of `pr-19001` / `issue-15656` names can be told apart at a glance.
export const WORKSPACE_TITLE_ANNOTATION = 'dev.rancher.io/title';
/** On a namespace made by the dashboard-preview app: a build to look at, not a workspace to work in. */
export const PREVIEW_ANNOTATION = 'dev.rancher.io/preview';
export const WORKSPACE_SCHEME_ANNOTATION = 'dev.rancher.io/scheme';
export const DEFAULT_WORKSPACE_PORT = 8005;
export const DEFAULT_WORKSPACE_SCHEME = 'http';

/**
 * Where a workspace's tree is - and it is the same path in two pods.
 *
 * A workspace's own pod mounts its tree at `/workspaces/<name>`, and the agent pod mounts the
 * parent, so every workspace is at that same path there too. That is what lets one pod hold
 * every conversation: claude runs in the agent pod, with the workspace's checkout as its
 * working directory and the agent's single login as its home, while each command it runs is
 * forwarded into the workspace's own pod - where the dev server, the browser and the toolchain
 * are - at the very same path. Nothing has to be translated between the two halves, which is
 * why the tree is not simply `/workspace` any more: one pod cannot hold two of those.
 */
export const WORKSPACES_ROOT = '/workspaces';

/** A workspace's tree. */
export function workspaceRoot(name: string): string {
  return `${ WORKSPACES_ROOT }/${ name }`;
}

/** Its checkout, which is what a conversation about it starts in. */
export function workspaceWorkdir(name: string): string {
  return `${ workspaceRoot(name) }/dashboard`;
}

/** Where the tunnel that carries a conversation's commands into the workspace's pod lives. */
export function workspaceShellWrapper(name: string): string {
  return `${ workspaceRoot(name) }/bin/dev-shell`;
}

/**
 * The agent pod's own durable directory, and the home inside it.
 *
 * One login for every conversation in this dashboard, workspace conversations included: it is
 * the pod that holds them all now, so there is one credential to keep alive instead of one per
 * workspace going stale on its own schedule.
 */
export const AGENT_WORKSPACE = '/workspace';
export const AGENT_HOME = `${ AGENT_WORKSPACE }/.home`;

/** The in-cluster API, as pods reach it. The harness's skills read it as $CLAUDE_HARNESS_API. */
export const DEV_API_IN_CLUSTER = 'http://dev-api.dev-system.svc:8080';

// ── Leased tooling: the lte- workspaces ─────────────────────────────────────────────────────
//
// A workspace made this way holds only what a unit of work manipulates - the checkout, the
// artifacts, the CLI tools an agent uses on them - and runs nothing. Everything that costs
// something while it is up is a *tool*: a dev server, a storybook, a Rancher to test against,
// a browser. A tool is started when it is needed, carries a lease, and is torn down when the
// lease runs out, when the agent releases it, or when the workspace goes.
//
// They are marked in the name, when it fits, so that every list, every namespace and every tree
// says which kind of workspace it is at a glance. The mark is for a person to read, not for code to
// decide by: since step 17 whether a workspace is leased is its Installation's label
// (`dev.rancher.io/leased`, workspace-identity.mjs), because a name with no room for the prefix is
// still a leased workspace. Existing workspaces are untouched: they keep the `rancher-dev` App and
// their unprefixed names, and nothing here changes how they run.
export const LTE_PREFIX = 'lte-';

/** The slim workspace App: a checkout and a toolbelt, with no server in the pod. */
export const LTE_APP = 'lte-workspace';

/**
 * Whether a name wears the leased mark: only for showing a name without it (workspaceTitle). What a
 * workspace is - leased or not - is its identity's `leased`, never this.
 */
export function isLte(name: string): boolean {
  return String(name || '').startsWith(LTE_PREFIX);
}

/**
 * The tools a workspace can attach, and what each one is.
 *
 * `browser` is not a pod: the shared github-browser in dev-system serves every workspace, and
 * starting the browser tool opens a CDP browser context of its own on it (its own cookies,
 * storage and window), which is what keeps two agents out of each other's tabs. The rest are
 * Apps: `lte-<kind>` in Apps Plus, rendered into a namespace of their own.
 *
 * `firefox` is a pod, and it is a pod rather than a second shared browser for a reason that is
 * Firefox's rather than ours: its WebDriver BiDi accepts exactly one session at a time, so the
 * trick that makes one Chromium serve everybody has no equivalent. One per workspace, leased
 * like the others.
 *
 * `e2e` is a pod that serves nothing: Cypress's browsers and libraries with Xvfb kept running, on
 * the workspace's tree, for an agent to run the end-to-end tests in through `e2e-shell`. The
 * workspace pod has neither the libraries nor a display, and is meant to run nothing.
 */
export const TOOL_KINDS = ['dev-server', 'storybook', 'rancher', 'browser', 'firefox', 'e2e', 'rancher-master'] as const;
export type ToolKind = typeof TOOL_KINDS[number];

/**
 * The Apps the pod-backed tools are rendered from, by kind. `extension-live` (live dev, Phase 1) builds the
 * Dev extension from a dev-extension-priv workspace; it is not in TOOL_KINDS, so no page offers it to every
 * workspace: the owner starts it from the dashboard, and an agent never does.
 */
export const TOOL_APPS: Record<string, string> = {
  'dev-server':     'lte-dev-server',
  storybook:        'lte-storybook',
  rancher:          'lte-rancher',
  firefox:          'lte-firefox',
  e2e:              'lte-e2e',
  'extension-live': 'lte-extension-live',
};

/** On a tool's namespace and objects: which tool it is, and whose. */
export const LABEL_TOOL = 'dev.rancher.io/tool';
export const LABEL_TOOL_OF = 'dev.rancher.io/tool-of';

/**
 * When the lease runs out (ISO), on the tool's namespace.
 *
 * The lease is the point of the whole arrangement. An agent is told to release a tool when it
 * is done with it and mostly does; the lease is what covers the times it does not - a
 * conversation that ended mid-task, a pane that was closed, a person who walked away. dev-api
 * sweeps expired tools every minute, so the worst case for a forgotten dev server is the rest
 * of its lease rather than the rest of the week.
 */
export const LEASE_ANNOTATION = 'dev.rancher.io/lease-expires';
/** What was asked for, in minutes, so a renewal knows how long to add. */
export const LEASE_MINUTES_ANNOTATION = 'dev.rancher.io/lease-minutes';
/** How long a tool gets when nobody says: long enough for a real piece of work, short enough to forget. */
export const DEFAULT_LEASE_MINUTES = 90;
