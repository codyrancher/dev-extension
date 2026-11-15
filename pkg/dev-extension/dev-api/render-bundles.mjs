// What dev-api renders an Installation into, and how it tells a render that is due from one that is
// not (step 11 of the data-model refactor, CO-11 and DD-4b).
//
// Until step 11 two parties rendered a workspace's Bundle: dev-api once, when it made the workspace,
// and every open tab again on its sweep, through the Apps Plus model, whenever the Installation carried
// no `rendered-from` stamp or one from another App definition. dev-api never stamped, so every tab
// re-rendered what dev-api had just written, and a change to the output restarted the pod in the
// middle of its setup. Now dev-api renders every Installation that does not provision a cluster
// (render-core.mjs, rendersInBrowser), and renders it again only when the fingerprint of what it
// renders from moves: the App's definition (its templates and values) and the Installation's own spec.
// It hears both on its informer, so a change is rendered within seconds and nothing polls.
//
// The Bundles are what the Apps Plus model's syncBundle writes, from the same templates
// (render-core.mjs): one per Fleet workspace the targets fall in, each with the rendered resources,
// its targets and the Installation's namespace as Fleet's default; a Bundle of the Installation left in
// a workspace it no longer targets is removed, as pruneBundles does.
//
// Pure: the apiserver calls are server.mjs's (wsRenderBundle). Inlined into server.mjs, so every
// top-level name starts with `render`/`RENDER_`.

import { renderAppTemplates } from '../render-core.mjs';

/**
 * What a render reads that is not in the App or the Installation: the renderer itself. Raised when
 * render-core.mjs's output changes for the same inputs, so every Installation is rendered again once.
 */
export const RENDER_VERSION = 1;

/** Where the local cluster's Bundles live, and the workspace Apps Plus falls back to for a cluster it does not know. */
export const RENDER_LOCAL_WORKSPACE = 'fleet-local';

/** Where a downstream cluster's Bundles live when Rancher made the cluster, which is always looked in when pruning. */
export const RENDER_DEFAULT_WORKSPACE = 'fleet-default';

/** The namespace Fleet applies a Bundle's unnamespaced resources to when the Installation names none: the model's DEFAULT_TARGET_NAMESPACE. */
export const RENDER_DEFAULT_NAMESPACE = 'default';

/** A value as JSON with every object's keys sorted, so the same content is always the same text. */
export function renderCanonical(value) {
  if (Array.isArray(value)) {
    return `[${ value.map((v) => renderCanonical(v === undefined ? null : v)).join(',') }]`;
  }
  if (value && typeof value === 'object') {
    return `{${ Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${ JSON.stringify(k) }:${ renderCanonical(value[k]) }`).join(',') }}`;
  }

  return JSON.stringify(value === undefined ? null : value);
}

/** FNV-1a, as the rest of the product fingerprints definitions with (apps.ts definitionVersion), as hex. */
function renderHash(text) {
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The fingerprint of everything a render of this Installation reads: the renderer's version, the App's
 * name and spec (its templates and default values), and the Installation's name and spec (its App, its
 * namespace, targets and values). Two halves, so a collision in one is not a collision in the other.
 * Its metadata is left out - the stamps live there, and a label or an annotation changes no Bundle -
 * and so is its status.
 */
export function renderFingerprint(app, instance) {
  const appPart = renderCanonical({ name: app?.metadata?.name || '', spec: app?.spec || {} });
  const instancePart = renderCanonical({ name: instance?.metadata?.name || '', spec: instance?.spec || {} });

  return `${ RENDER_VERSION }.${ renderHash(appPart) }.${ renderHash(instancePart) }`;
}

/**
 * Which Fleet workspace each target cluster's Bundle goes in, from Fleet's own clusters
 * (`name -> namespace`), as the model's targetsByWorkspace has it: a cluster Fleet does not list goes
 * in RENDER_LOCAL_WORKSPACE. `fleetOf` null says the clusters could not be read; then only `local` is
 * known, and any other target is a failure rather than a guess, since a guess would put the Bundle where
 * Fleet cannot deliver it and prune the one that works.
 */
export function renderWorkspaces(instance, fleetOf) {
  const out = new Map();

  for (const target of instance?.spec?.targets || []) {
    const cluster = String(target?.clusterName || '');

    if (!cluster) {
      continue;
    }
    let namespace = fleetOf?.get(cluster) || '';

    if (!namespace) {
      if (!fleetOf && cluster !== 'local') {
        throw new Error(`Fleet's clusters could not be read, so which workspace ${ cluster }'s Bundle goes in is not known`);
      }
      namespace = RENDER_LOCAL_WORKSPACE;
    }
    out.set(namespace, [...(out.get(namespace) || []), { clusterName: cluster }]);
  }

  return out;
}

/** The Bundles an Installation should have: `{ namespace, spec }` for each workspace its targets fall in. */
export function renderWanted(app, instance, fleetOf) {
  const resources = renderAppTemplates(app, instance);
  const defaultNamespace = instance?.spec?.namespace || RENDER_DEFAULT_NAMESPACE;

  return [...renderWorkspaces(instance, fleetOf)].map(([namespace, targets]) => ({ namespace, spec: { resources, targets, defaultNamespace } }));
}

/** Every workspace a Bundle of an Installation could be in: the two fixed ones and each Fleet cluster's, as the model's candidateWorkspaces. */
export function renderCandidates(fleetOf) {
  return [...new Set([RENDER_LOCAL_WORKSPACE, RENDER_DEFAULT_WORKSPACE, ...(fleetOf ? fleetOf.values() : [])])];
}

/**
 * Whether a held Bundle already says what `spec` says: the same resources (name and content, in order),
 * the same target clusters and the same default namespace. Fleet's own defaults on the spec
 * (`targetCustomizationMode` and the like) are not compared, and a write keeps them.
 */
export function renderSame(held, spec) {
  const was = held?.spec || {};
  const pairs = (list) => JSON.stringify((list || []).map((r) => [r?.name || '', r?.content || '']));
  const clusters = (list) => JSON.stringify((list || []).map((t) => t?.clusterName || ''));

  return pairs(was.resources) === pairs(spec.resources) && clusters(was.targets) === clusters(spec.targets) && (was.defaultNamespace || '') === (spec.defaultNamespace || '');
}

/** Whether a Bundle is this Installation's to remove: its label, or an owner reference to it. */
export function renderOwned(bundle, instance) {
  const name = instance?.metadata?.name;

  return !!name && (bundle?.metadata?.labels?.['appsplus.io/instance'] === name ||
    (bundle?.metadata?.ownerReferences || []).some((o) => o?.kind === 'AppInstance' && o?.name === name && (!o.uid || o.uid === instance?.metadata?.uid)));
}

/** A new Bundle for one workspace: labelled and owned as the model and the share skill make them, so deleting the Installation takes it. */
export function renderBundleBody(bundleName, instance, namespace, spec) {
  return {
    apiVersion: 'fleet.cattle.io/v1alpha1',
    kind:       'Bundle',
    metadata:   {
      name:            bundleName,
      namespace,
      labels:          { 'appsplus.io/instance': instance.metadata.name },
      ownerReferences: [{
        apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: instance.metadata.name, uid: instance.metadata.uid, blockOwnerDeletion: true,
      }],
    },
    spec,
  };
}

/**
 * What the render check does with one Installation whose fingerprint is not the one it carries: wait
 * until the change has settled (`due`), so a page saving it through the Apps Plus model or the share
 * skill writing its own Bundle finishes first and the render finds nothing left to write; then render.
 * `seen` is the check's memory of it, `{ fp, due }`, replaced when the fingerprint moves again. Answers
 * `{ seen, render }`: render now, or keep waiting until `seen.due`.
 */
export function renderDue(seen, fp, now, settleMs) {
  const held = seen && seen.fp === fp ? seen : { fp, due: now + settleMs };

  return { seen: held, render: now >= held.due };
}
