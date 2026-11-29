// The live UIPlugin, `dev-extension-live` (agents/docs/live-dev/plan.md §6.2, decision A, and Phase 3): the object that
// makes Rancher load the extension-live tool's build on every page, what it must say, and who changes it when.
//
// Decision A: the owner's tab creates it, as the person, through Steve, the way the page's installers write; dev-api
// never creates it. dev-api only patches it (a new binding points it at another workspace's tool) and deletes it
// when the slot goes (a stop, the lease's sweep, a workspace deleted), by name, with a Role in
// cattle-ui-plugin-system that grants get, patch and delete on this one name and nothing else. So dev-api's account
// cannot put a script of its own into Rancher's pages: it can only move or remove the one a person made.
//
// Plain, importing only the settings: the page bundles it, and dev-api inlines it at top level, so every top-level
// name starts with `livePlugin` or `LIVE_PLUGIN_`.
import { devSettings } from './dev-settings.mjs';

/** The UIPlugin's name. The live bundle's script id, and its UMD global, is `${name}-${version}` (live-tool.mjs). */
export const LIVE_PLUGIN_NAME = 'dev-extension-live';

/** Where Rancher keeps UIPlugins, the released `dev-extension` among them. */
export const LIVE_PLUGIN_NAMESPACE = 'cattle-ui-plugin-system';

/**
 * The version, which is the build's: the live build is a UMD library named `dev-extension-live-1.0.0`
 * (live-tool.mjs's LIVE_LIBRARY), and Rancher's loader waits for `window[`${name}-${version}`]`. So the version is
 * fixed for as long as the library's name is, and a new build changes the served entry, not this. A version moved
 * per build would name a global no build defines, and Rancher's Extensions page would offer "reload" in every tab
 * that has it open, on every save.
 */
export const LIVE_PLUGIN_VERSION = '1.0.0';

/**
 * The repositories whose checkout the live slot builds: pkg/dev-extension, which only this extension's own
 * repository has. The cluster's `extensionRepo` setting, so none while it is unset.
 */
export function livePluginRepos() {
  return devSettings().extensionRepo ? [devSettings().extensionRepo] : [];
}

/** The tool's Service port, which its proxy path names (the tool's ClusterIP Service publishes 80). */
const LIVE_PLUGIN_SERVICE_PORT = 80;

/**
 * Where the browser fetches the live entry: the tool's Service through the apiserver's service proxy, relative to
 * Rancher's origin. With `direct: "true"` Rancher's loader uses the endpoint itself as the script's src (shell
 * 3.0.11's loadPluginAsync), so the browser asks Rancher, carrying the session cookie, and the build's chunks are
 * fetched beside it (`.../proxy/chunks/...`).
 */
export function livePluginEndpoint(namespace, port = LIVE_PLUGIN_SERVICE_PORT) {
  return `/k8s/clusters/local/api/v1/namespaces/${ namespace }/services/http:${ namespace }:${ port }/proxy/entry.js`;
}

/** The tool namespace an endpoint names, or '' when it names none. */
export function livePluginNamespaceOf(endpoint) {
  return (/\/api\/v1\/namespaces\/([a-z0-9-]+)\/services\//.exec(String(endpoint || '')) || [])[1] || '';
}

/**
 * The UIPlugin a tab creates. `annotations` are the package's own (package.json's `rancher.annotations`): the
 * extensions API and Rancher versions it needs, which Rancher's loader checks before it loads any plugin.
 *
 * `noCache: true`: Rancher keeps no copy, so every build is fetched from the tool. `noAuth: false`: the entry needs a
 * session, and the login page has no product to start anyway (plan §4). `developer: "true"` marks it in Rancher's
 * Extensions page as a developer load, which is what it is.
 */
export function livePluginBody({ namespace, annotations = {} }) {
  const wanted = (key) => (annotations[key] ? { [key]: String(annotations[key]) } : {});

  return {
    apiVersion: 'catalog.cattle.io/v1',
    kind:       'UIPlugin',
    metadata:   {
      name:      LIVE_PLUGIN_NAME,
      namespace: LIVE_PLUGIN_NAMESPACE,
      labels:    { 'dev.rancher.io/live': 'true' },
    },
    spec: {
      plugin: {
        name:     LIVE_PLUGIN_NAME,
        version:  LIVE_PLUGIN_VERSION,
        endpoint: livePluginEndpoint(namespace),
        noCache:  true,
        noAuth:   false,
        metadata: {
          direct:                                   'true',
          developer:                                'true',
          'catalog.cattle.io/ui-extensions-version': '>= 3.0.0 < 5.0.0',
          ...wanted('catalog.cattle.io/ui-extensions-version'),
          ...wanted('catalog.cattle.io/rancher-version'),
          'catalog.cattle.io/display-name':         'Dev Extension (live)',
        },
      },
    },
  };
}

/**
 * The rules of dev-api's Role in cattle-ui-plugin-system: read, move and remove the live UIPlugin, by its name, and
 * read Dev's own.
 * No `create`: a create cannot be narrowed by name (the apiserver authorizes it before the object has one), so it
 * would let dev-api's account make any UIPlugin, which is a script in every Rancher page. Keys in the order the
 * apiserver hands them back, so the page's comparison does not see a change on every load.
 */
export const LIVE_PLUGIN_RULES = [
  {
    apiGroups: ['catalog.cattle.io'], resourceNames: [LIVE_PLUGIN_NAME], resources: ['uiplugins'], verbs: ['delete', 'get', 'patch'],
  },
  // Read only, Dev's own UIPlugin: the default skills repository its published chart names (dev-settings.mjs,
  // onboarding P4). Never written.
  {
    apiGroups: ['catalog.cattle.io'], resourceNames: ['dev-extension'], resources: ['uiplugins'], verbs: ['get'],
  },
];

/**
 * What the slot's record (`GET /live`) says about the UIPlugin: `absent`, `present` (it points at the slot's tool),
 * `stale` (it points elsewhere, or says another version: dev-api patches it), or `unknown` (it could not be read).
 */
export function livePluginState(plugin, binding) {
  if (plugin === undefined) {
    return 'unknown';
  }
  if (!plugin) {
    return 'absent';
  }
  const spec = plugin.spec?.plugin || {};

  if (binding && (spec.endpoint !== livePluginEndpoint(binding.namespace) || spec.version !== LIVE_PLUGIN_VERSION)) {
    return 'stale';
  }

  return 'present';
}

/**
 * What dev-api does to the UIPlugin, given the slot's binding (live-slot.mjs's liveSlotBinding) and the UIPlugin as
 * read (null when there is none): `{ act: 'none' | 'delete' | 'patch', patch?, why }`.
 *
 * - None there: nothing. dev-api never creates it; a tab does (livePluginWanted).
 * - No slot, a slot on its way out, or the slot whose tool was just stopped (`gone`, a namespace the informer may
 *   not have seen go yet): delete. A live UIPlugin with no tool behind it is a failed script in every tab.
 * - The slot is another workspace's, or the version is not the build's: patch the endpoint and the version, and
 *   nothing else of what the person wrote.
 */
export function livePluginAction({ binding = null, plugin = null, gone = '' } = {}) {
  if (!plugin) {
    return { act: 'none', why: 'there is no live UIPlugin' };
  }
  if (!binding || binding.removing || (gone && binding.namespace === gone)) {
    return { act: 'delete', why: binding ? `the slot's tool ${ binding.namespace } is going` : 'nothing holds the live slot' };
  }
  const spec = plugin.spec?.plugin || {};
  const endpoint = livePluginEndpoint(binding.namespace);

  if (spec.endpoint !== endpoint || spec.version !== LIVE_PLUGIN_VERSION) {
    return {
      act:   'patch',
      patch: { spec: { plugin: { endpoint, version: LIVE_PLUGIN_VERSION } } },
      why:   `the slot is ${ binding.workspace }'s, at ${ binding.namespace }`,
    };
  }

  return { act: 'none', why: 'it points at the slot\'s tool' };
}

/**
 * Whether a tab should create the UIPlugin now, from the slot's record: the slot is held and not going, its tool
 * serves a build (before the first one every tab would load a 503), and dev-api read no UIPlugin. A record from a
 * dev-api older than Phase 3 says nothing about the plugin, and is not taken for "absent".
 */
export function livePluginWanted(record) {
  const bound = record?.bound;

  return !!(bound && !bound.removing && record.plugin === 'absent' && Number(record.build?.serving) > 0 && record.tool?.namespace);
}
