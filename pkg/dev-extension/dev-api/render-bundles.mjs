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
// Multi-user P1.7: an Installation that names a values Secret (render-core.mjs, renderValuesSecretName) is rendered
// with that Secret's values, is held back while the Secret is missing, and is rendered again when the Secret is
// written. P1.9a: a render that would restart a workspace's pod waits for the roll gate (renderRollGate).
//
// Pure: the apiserver calls are server.mjs's (wsRenderBundle). Inlined into server.mjs, so every
// top-level name starts with `render`/`RENDER_`.

import { renderAppTemplates, renderValuesSecretName, renderSecretValues } from '../render-core.mjs';

/**
 * What a render reads that is not in the App or the Installation: the renderer itself. Raised when
 * render-core.mjs's output changes for the same inputs, so every Installation is rendered again once.
 */
export const RENDER_VERSION = 1;

/**
 * The renderer each built-in arrived with, after the first. An App whose templates use one is fingerprinted with that
 * version, so an Installation an older dev-api rendered from it (the `${...}` left as written) is rendered again once a
 * dev-api that knows it runs, and every other Installation keeps the fingerprint it carries.
 */
export const RENDER_BUILT_IN_SINCE = { sourceVolume: 2 };

/** The renderer version an App's render depends on: RENDER_VERSION, or the newest built-in its templates use. */
export function renderVersionOf(app) {
  const templates = (app?.spec?.templates || []).map((t) => t?.content || '').join('\n');

  return Object.entries(RENDER_BUILT_IN_SINCE).reduce((v, [name, since]) => (templates.includes(`\${${ name }}`) ? Math.max(v, since) : v), RENDER_VERSION);
}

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
 *
 * One that names a values Secret (P1.7) adds the Secret it read, by uid and resourceVersion: a write of
 * the Secret's data moves it, and so renders again. Not its data, nor a hash of it: the stamp is on the
 * Installation, which more people may read than the Secret. An Installation that names none has the
 * fingerprint it had before P1.7, so nothing is rendered again for the release.
 */
export function renderFingerprint(app, instance, secret = null) {
  const appPart = renderCanonical({ name: app?.metadata?.name || '', spec: app?.spec || {} });
  const instancePart = renderCanonical({ name: instance?.metadata?.name || '', spec: instance?.spec || {} });
  const values = renderValuesSecretName(instance) ? `.${ renderHash(`${ secret?.metadata?.uid || '' }/${ secret?.metadata?.resourceVersion || '' }`) }` : '';

  return `${ renderVersionOf(app) }.${ renderHash(appPart) }.${ renderHash(instancePart) }${ values }`;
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

/**
 * The Bundles an Installation should have: `{ namespace, spec }` for each workspace its targets fall in. `secret` is
 * its values Secret as read, when it names one (render-core.mjs, renderValuesHold says when it must).
 */
export function renderWanted(app, instance, fleetOf, secret = null) {
  const resources = renderAppTemplates(app, instance, renderValuesSecretName(instance) ? renderSecretValues(secret) : {});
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

/**
 * Whether a held Bundle is `spec` but for the `replicas: 1` workspaces were rendered with before V101, and is left as it
 * is: Fleet applies a release first made by Helm 3 from the client, where a line that goes sets 1 and starts a paused
 * workspace. Not one Fleet has yet to apply: that line is what it refuses while the workspace is paused.
 */
export function renderLeft(held, spec) {
  const { resources = [] } = held?.spec || {};
  const { waitApplied, errApplied } = held?.status?.summary || {};

  return !waitApplied && !errApplied && renderSame({ spec: { ...held?.spec, resources: resources.map((r) => ({ ...r, content: (r.content || '').replace(/^  replicas: 1\n/m, '') })) } }, spec);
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

// -- P1.9a: the roll gate --------------------------------------------------------------------------
//
// A workspace pod restarts when its Deployment's pod template changes, and P1.12b's template change must not restart
// one while it works, before its tree's dev-shell is ready, or before the new image is on its node. The gate
// (tree-links.mjs, treeLinksGateFor) says whether it may; this asks it, only for a render that would restart one.

/** The label a workspace App carries (config/constants.ts, APP_KIND_LABEL and APP_KIND_WORKSPACE): only its pods are gated. */
const RENDER_WORKSPACE_KIND = ['dev.rancher.io/kind', 'workspace'];

/**
 * The pod template of the Deployment in rendered resources, as the gate reads it: `{ text, spec: { containers } }`,
 * `text` the template's lines exactly as rendered, and each container's `name` and `image`. null when there is no
 * Deployment. Read from the YAML's lines rather than parsed, since dev-api carries no YAML parser: the workspace
 * Apps' templates (lte.ts, apps.ts) are written by this product in one shape, a document's `kind: Deployment` at
 * the left margin and its `template:` two spaces in under `spec:`.
 */
export function renderPodTemplate(resources) {
  for (const resource of resources || []) {
    for (const doc of String(resource?.content || '').split(/^---[ \t]*$/m)) {
      const lines = doc.split('\n');

      if (!lines.some((line) => /^kind:\s*Deployment\s*$/.test(line))) {
        continue;
      }
      const at = lines.findIndex((line, i) => /^ {2}template:\s*$/.test(line) && lines.slice(0, i).some((l) => /^spec:\s*$/.test(l)));

      if (at < 0) {
        continue;
      }
      const block = [];

      for (const line of lines.slice(at + 1)) {
        if (line.trim() && !/^ {3}/.test(line)) {
          break;
        }
        block.push(line);
      }
      const containers = [];
      let list = -1;
      let item = -1;

      // `containers:`'s items: each `- ` at the items' indent starts one, and its own keys are on that line or two
      // spaces in; anything deeper (an env list's `- name:`) is not a container's.
      for (const line of block) {
        const indent = line.search(/\S/);
        const field = line.match(/^\s*(?:- )?([A-Za-z]+):\s*(\S+)\s*$/);

        if (indent < 0) {
          continue;
        }
        if (/^\s*containers:\s*$/.test(line)) {
          [list, item] = [indent, -1];
          continue;
        }
        if (list < 0) {
          continue;
        }
        if (indent < list || (indent === list && !line.trimStart().startsWith('- '))) {
          list = -1;
          continue;
        }
        if (item < 0 && line.trimStart().startsWith('- ')) {
          item = indent;
        }
        if (indent === item && line.trimStart().startsWith('- ')) {
          containers.push({ name: '', image: '' });
        }
        if (containers.length && field && ['name', 'image'].includes(field[1]) && (indent === item || indent === item + 2)) {
          containers[containers.length - 1][field[1]] = field[2].replace(/^["']|["']$/g, '');
        }
      }

      return { text: block.join('\n').replace(/\s+$/, ''), spec: { containers } };
    }
  }

  return null;
}

/**
 * The new pod template when writing `spec` over the held Bundle would restart a workspace's pod: the App is a
 * workspace App, a Bundle is held (a first render starts a pod rather than restarting one), and the Deployment's pod
 * template differs. null otherwise, and then nothing is asked.
 */
export function renderRollTemplate(app, held, spec) {
  const [label, kind] = RENDER_WORKSPACE_KIND;

  if (app?.metadata?.labels?.[label] !== kind || !held?.spec) {
    return null;
  }
  const next = renderPodTemplate(spec?.resources);
  const was = renderPodTemplate(held.spec.resources);

  return next && was && next.text !== was.text ? next : null;
}

/**
 * Whether this render may write `spec` over `held`: `{ roll: true }` when it restarts no workspace pod or the gate
 * lets it, else the gate's `{ roll: false, waiting, why }`, and then nothing of the render is written and the running
 * template stays until a later render asks again. `gate` is tree-links.mjs's (server.mjs's treeLinksGate); without
 * one, nothing waits.
 */
export async function renderRollGate(gate, app, instance, held, spec) {
  const template = renderRollTemplate(app, held, spec);

  if (!template || !gate) {
    return { roll: true };
  }

  return gate.check(instance?.metadata?.name || '', template);
}
