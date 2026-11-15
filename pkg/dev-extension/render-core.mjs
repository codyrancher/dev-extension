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

/** The App's defaults, the Installation's overrides on top, and the values the pair knows about itself. */
export function mergeAppValues(app, instance) {
  const namespace = instance?.spec?.namespace || 'default';

  return {
    ...(app?.spec?.values || {}),
    ...(instance?.spec?.values || {}),
    app:      app?.metadata?.name || instance?.spec?.app || '',
    install:  instance?.metadata?.name || '',
    // The name `install` had before Installations were called that; an App still using it renders.
    instance: instance?.metadata?.name || '',
    // The cluster an Installation provisions, so its resource and cluster templates agree on it.
    cluster:  instance?.clusterName || instance?.spec?.provisionCluster?.name || instance?.metadata?.name || '',
    namespace,
  };
}

/** Every template of the App, rendered for this Installation, as `{ name, content }`. */
export function renderAppTemplates(app, instance) {
  const values = mergeAppValues(app, instance);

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
export const RENDER_BUILT_INS = ['app', 'install', 'cluster', 'namespace', 'cloudCredential', 'instance'];

/** Whether a value is given: something other than empty. */
function renderValueSet(bag, key) {
  const value = bag?.[key];

  return value !== undefined && value !== null && `${ value }`.trim() !== '';
}

/**
 * What an Installation that provisions no cluster still owes its App: the values the App declares
 * without a default that the Installation does not give either. Rendering one with any missing would
 * deploy `${name}` as written, so it is held back and the last good render stands. render.ts's
 * missingValues asks this, and adds the cluster template's values for one that provisions.
 */
export function renderMissingValues(app, instance) {
  return Object.keys(app?.spec?.values || {})
    .filter((name) => !RENDER_BUILT_INS.includes(name))
    .filter((name) => !renderValueSet(app?.spec?.values, name) && !renderValueSet(instance?.spec?.values, name));
}
