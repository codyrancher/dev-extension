/**
 * Rendering an App's templates for one Installation: the core, shared.
 *
 * render.ts is what the dashboard's Apps Plus model renders with when an Installation is saved -
 * the App's templates, `${name}` substituted, written into a Fleet Bundle. dev-api makes a
 * workspace by itself now (a review that starts with nobody's dashboard open), and a Bundle it
 * writes has to be the Bundle the dashboard would have written, or the two would fight over it the
 * next time somebody saves. So the substitution and the values it uses are here, once, and both
 * import them, with the rule for which of the two renders an Installation (step 11). Pure and
 * importless: tests/render-core.test.mjs.
 */

// No whitespace inside the braces, deliberately: `${ name }` is how a JavaScript template literal
// or a shell script in a ConfigMap breathes, and the spacing is the tell between ours and theirs.
export const VARIABLE = /\$\{([A-Za-z0-9_.-]+)\}/g;

/** Replace `${name}` for the names in the bag, and leave every other `${...}` exactly as written. */
export function substituteValues(source, values) {
  return (source || '').replace(VARIABLE, (match, key) => {
    const value = values[key];

    return value === undefined || value === null ? match : String(value);
  });
}

// The values that are credentials (multi-user P1.7, spec S14): never in an Installation's spec.values, which
// anybody who may read Installations reads, but in the Secret dev-system/dev-values-<its name>, which the
// Installation names by RENDER_VALUES_ANNOTATION. Spelled as ui-aggregator-api/names.mjs spells them, for the
// aggregator that writes the Secret; the page, dev-api and the migration read them here.

/** The annotation an Installation names its values Secret by. */
export const RENDER_VALUES_ANNOTATION = 'dev.rancher.io/values-secret';
/** That Secret's name, before the Installation's, in RENDER_VALUES_NAMESPACE. */
export const RENDER_VALUES_PREFIX = 'dev-values-';
export const RENDER_VALUES_NAMESPACE = 'dev-system';
/** The keys a values Secret holds, and the only ones read from it. `adminPassword` is a Rancher's own admin password. */
export const RENDER_VALUES_KEYS = ['adminPassword', 'agentToken', 'cloudCredentials', 'githubClientSecret', 'sourceToken'];

/**
 * The values Secret an Installation names: `dev-values-<its name>`, or '' when it names none. A name that is any
 * other Secret's is '' too, so an Installation cannot have another Installation's values, or any Secret, rendered.
 */
export function renderValuesSecretName(instance) {
  const name = instance?.metadata?.name || '';
  const named = instance?.metadata?.annotations?.[RENDER_VALUES_ANNOTATION] || '';

  return name && named === `${ RENDER_VALUES_PREFIX }${ name }` ? named : '';
}

/** A values Secret's data as plain strings, RENDER_VALUES_KEYS only. atob and TextDecoder: in the page and in node alike. */
export function renderSecretValues(secret) {
  const data = secret?.data || {};

  return Object.fromEntries(RENDER_VALUES_KEYS.filter((key) => typeof data[key] === 'string').map((key) => [key, new TextDecoder().decode(Uint8Array.from(atob(data[key]), (c) => c.charCodeAt(0)))]));
}

/**
 * Why an Installation cannot be rendered yet for its values Secret, or '' when it can: it names one, and `secret`
 * (as read; null when there is none) is missing. Rendering without it would deploy the App's defaults in place of
 * the credentials - a preview that fetches with `Bearer none` - so it is held back until the Secret is written,
 * which is just after the Installation is made.
 */
export function renderValuesHold(instance, secret) {
  const name = renderValuesSecretName(instance);

  return name && !secret ? `its values Secret ${ RENDER_VALUES_NAMESPACE }/${ name } does not exist yet` : '';
}

/** The node's directory of workspace trees, one directory per workspace. */
export const RENDER_TREES_ROOT = '/var/lib/rancher/dev-workspaces';

/** A workspace's own build of a kind, as the Share tab leaves it: `<workspace>/share/<kind>` (previews.ts shareSourceDir). */
const RENDER_SHARE_DIR = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?\/share\/(dashboard|storybook)$/;

/**
 * The volume a preview reads its build from (the built-in `sourceVolume`), as one line of YAML. A `sourceDir` that is
 * a workspace's build mounts that directory, which must already be there: `Directory`, so a missing one leaves the
 * pod waiting rather than having the kubelet make an empty one, root-owned, that the Workspaces page then lists. A
 * build from `ref` (`none`), or anything that is not a workspace's build, mounts no tree at all.
 */
export function renderSourceVolume(sourceDir) {
  const dir = String(sourceDir ?? '');

  return RENDER_SHARE_DIR.test(dir) ? `hostPath: { path: ${ RENDER_TREES_ROOT }/${ dir }, type: Directory }` : 'emptyDir: {}';
}

/**
 * The App's defaults, the Installation's overrides on top, its values Secret's on top of those (`secretValues`,
 * renderSecretValues of it; the Secret is where a credential is, so it wins over a copy left in spec.values while
 * the migration moves it), and the values the pair knows about itself, which none of those can override.
 */
export function mergeAppValues(app, instance, secretValues = {}) {
  const namespace = instance?.spec?.namespace || 'default';
  const given = {
    ...(app?.spec?.values || {}),
    ...(instance?.spec?.values || {}),
    ...(secretValues || {}),
  };

  return {
    ...given,
    app:      app?.metadata?.name || instance?.spec?.app || '',
    install:  instance?.metadata?.name || '',
    // The name `install` had before Installations were called that; an App still using it renders.
    instance: instance?.metadata?.name || '',
    // The cluster an Installation provisions, so its resource and cluster templates agree on it.
    cluster:  instance?.clusterName || instance?.spec?.provisionCluster?.name || instance?.metadata?.name || '',
    namespace,
    sourceVolume: renderSourceVolume(given.sourceDir),
  };
}

/** Every template of the App, rendered for this Installation (and its values Secret's values), as `{ name, content }`. */
export function renderAppTemplates(app, instance, secretValues = {}) {
  const values = mergeAppValues(app, instance, secretValues);

  return (app?.spec?.templates || []).map((template, i) => ({
    name:    substituteValues(template?.name || `resource-${ i }.yaml`, values),
    content: substituteValues(template?.content || '', values),
  }));
}

// Who renders which Installation (step 11 of the data-model refactor). There is one renderer for each,
// so two never write one Bundle in turn: dev-api renders every Installation that does not provision a
// cluster, again whenever what it renders from changes, and the browser renders the ones that do (the
// Ranchers), because only the Apps Plus model writes a provisioning cluster and its teardown. dev-api's
// finishDeletes releases Installations by the same rule.

/** The App's fingerprint of the definition it holds, `<version>|<fingerprint>`, which ensureDefaultApp writes (apps.ts). */
export const RENDER_DEFINITION_STAMP = 'dev.rancher.io/definition-by';

/**
 * Which App definition an Installation's Bundle was rendered from: the App's RENDER_DEFINITION_STAMP as
 * it was at the render. Every release's browser reads it, and one from before step 11 renders again and
 * rewrites it whenever it is not exactly the App's stamp, so dev-api writes exactly that here too.
 */
export const RENDERED_FROM = 'dev.rancher.io/rendered-from';

/**
 * dev-api's fingerprint of everything a render read (dev-api/render-bundles.mjs). Its own annotation,
 * not a longer RENDERED_FROM, because a tab from before step 11 would take a longer value for a stale
 * render and render again, and the two would rewrite each other on every sweep.
 */
export const RENDERED_INPUTS = 'dev.rancher.io/rendered-inputs';

/** Whether the browser renders and releases this Installation: one that provisions a cluster, which is every Rancher. */
export function rendersInBrowser(instance) {
  return !!instance?.spec?.provisionCluster?.enabled;
}

/** Names nobody has to give an Installation that provisions no cluster: render.ts's BUILT_IN_VALUES. */
export const RENDER_BUILT_INS = ['app', 'install', 'cluster', 'namespace', 'cloudCredential', 'instance', 'sourceVolume'];

/** Whether a value is given: something other than empty. */
function renderValueSet(bag, key) {
  const value = bag?.[key];

  return value !== undefined && value !== null && `${ value }`.trim() !== '';
}

/**
 * The values an Installation's values Secret gives: `secretValues` as read, or, when it was not read (a page's
 * state, which cannot wait on a read), every RENDER_VALUES_KEYS key the Secret holds if the Installation names one -
 * the render itself reads it, and holds back on what it lacks.
 */
export function renderValuesGiven(instance, secretValues) {
  if (secretValues) {
    return secretValues;
  }

  return renderValuesSecretName(instance) ? Object.fromEntries(RENDER_VALUES_KEYS.map((key) => [key, key])) : {};
}

/**
 * What an Installation that provisions no cluster still owes its App: the values the App declares
 * without a default that neither the Installation nor its values Secret gives. Rendering one with any
 * missing would deploy `${name}` as written, so it is held back and the last good render stands.
 * render.ts's missingValues asks this, and adds the cluster template's values for one that provisions.
 */
export function renderMissingValues(app, instance, secretValues) {
  const given = renderValuesGiven(instance, secretValues);

  return Object.keys(app?.spec?.values || {})
    .filter((name) => !RENDER_BUILT_INS.includes(name))
    .filter((name) => !renderValueSet(app?.spec?.values, name) && !renderValueSet(instance?.spec?.values, name) && !renderValueSet(given, name));
}
