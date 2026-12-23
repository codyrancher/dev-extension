// Apps Plus is where a workspace's template lives.
//
// This product used to carry its own list of templates - a container image, a port, a script -
// and its own code for turning one into a namespace, a Deployment and a Service. Apps Plus is
// already that: an App is a set of Kubernetes manifests with ${values} in them, and an
// Installation of it is Fleet applying those manifests to a cluster. So a template here IS an
// Apps Plus App, and a workspace IS an Installation of one, and the code that used to render a
// template into objects is gone in favour of the code that already does.
//
// Everything below goes through Apps Plus's own store models rather than raw HTTP, and that is
// load-bearing. Apps Plus has no controller in the cluster: an Installation is rendered into a
// Fleet Bundle by its model's `reconcile()`, in the browser, when the model is saved. An
// AppInstance object POSTed by hand is a record with nothing behind it until somebody opens
// Apps Plus. Going through `management/create` + `save()` gets that model, with its reconcile,
// and the Bundle appears the moment the workspace does.
//
// The models are there because Apps Plus is installed in the Rancher this product is served
// from. Where it is not, everything here fails with the one error that says so.

import {
  APP, APP_INSTANCE, LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER, LABEL_OWNER, DEFAULT_APP, WORKSPACE_PORT_ANNOTATION,
  APP_KIND_LABEL, APP_KIND_WORKSPACE, LEGACY_WORKSPACE_APPS,
  WORKSPACE_SCHEME_ANNOTATION,
  DEV_API_IN_CLUSTER,
} from './config/constants';
import { CHANNEL } from './channel';
import {
  WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER, DEV_SERVER_PROCESS
} from './workspace-config';
// The leased-tooling Apps: the slim workspace and the tools it attaches. Seeded here with the
// rest, so one pass over Apps Plus writes every definition this product owns.
import {
  lteApps, treeVolumes, treeOwnerScript, treeOwnerContainer, yamlItems, NONROOT_SECURITY, TREE_STORE_VOLUME,
  TREE_GITHUB_CHECKOUT, TREE_MODULES,
} from './lte';
import { WORKSPACE_IMAGE_RELEASED } from './workspace-image.mjs';
import { rancherSingleApp, rancherShareApp, rancherMasterApp } from './apps-rancher';
import { labVpnApp, VPN_APP } from './apps-vpn';
import { ensureAppsPlusCrds } from './apps-plus';
// The product's own log, which Settings shows: a render that failed must be findable.
import { note } from './dev-log.mjs';
// The same-origin fetch and cluster path every other Rancher call in this product goes through.
// Imported rather than reinvented so the CSRF header and the error shape stay in one place.
import {
  devFetch, clusterBase, activeCluster, currentOwner, installPinned, pinnedHere, GITHUB_BROWSER_CDP, GITHUB_BROWSER_IMAGE,
} from './api';
import { notePageWrite } from './page-calls';
import { uiAggKubePath, uiAggKubeWriteOr } from './ui-aggregator-write.mjs';
import { UI_AGG_INSTALLATIONS } from './ui-aggregator-api/names.mjs';
import { rendersInBrowser, RENDERED_FROM, RENDER_DEFINITION_STAMP } from './render-core.mjs';

// The Vuex store the dashboard hands every component. Untyped for the same reason the
// dashboard's own extensions leave it untyped: the shell exports no type for it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Store = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** What this product needs to know about an App to offer it as a template. */
export interface DevApp {
  id: string;
  label: string;
  description: string;
  /** The App's declared values, which a workspace can override. */
  values: Record<string, unknown>;
  /** The repository a workspace of this app works on, when the App declares one (a `repo` value). */
  repo: string;
  /** How many workspaces are installations of it. */
  installations: number;
  /** A workspace app: the dev tools pointed at a Rancher. See APP_KIND_LABEL. */
  workspace: boolean;
}

/**
 * What to say when `appsplus.io` is not there.
 *
 * It used to say "install the apps-plus extension", which was true while that was a second
 * extension. Apps Plus is part of this one now, so the only way to be here is that the CRDs
 * could not be created - which needs rights this Rancher gives an administrator - or that Steve
 * has not seen them yet, which one reload fixes.
 */
function missingAppsPlus(): Error {
  return new Error(
    'The appsplus.io types are not in this Rancher yet, and they are what holds workspace templates. '
    + 'This extension creates them on load if you can create a CRD here; reload once, and ask an administrator if it says this again.',
  );
}

function hasSchema(store: Store, type: string): boolean {
  try {
    return !!store.getters['management/schemaFor'](type);
  } catch {
    return false;
  }
}

export function appsPlusAvailable(store: Store): boolean {
  return hasSchema(store, APP) && hasSchema(store, APP_INSTANCE);
}

function requireAppsPlus(store: Store): void {
  if (!appsPlusAvailable(store)) {
    throw missingAppsPlus();
  }
}

function appFrom(model: Json, installations: number): DevApp {
  const values = model.spec?.values || {};

  return {
    id:          model.metadata?.name || '',
    label:       model.metadata?.name || '',
    description: model.spec?.description || '',
    values,
    repo:        typeof values.repo === 'string' ? values.repo : '',
    installations,
    workspace:   model.metadata?.labels?.[APP_KIND_LABEL] === APP_KIND_WORKSPACE || LEGACY_WORKSPACE_APPS.includes(model.metadata?.name),
  };
}

/** Every App, as a template. Sorted so the list reads the same way twice. */
export async function listApps(store: Store): Promise<DevApp[]> {
  requireAppsPlus(store);

  const [apps, instances] = await Promise.all([
    store.dispatch('management/findAll', { type: APP }),
    store.dispatch('management/findAll', { type: APP_INSTANCE }).catch(() => []),
  ]);

  const counts = new Map<string, number>();

  for (const instance of instances || []) {
    if (instance.metadata?.labels?.[LABEL_WORKSPACE]) {
      const app = instance.spec?.app || '';

      counts.set(app, (counts.get(app) || 0) + 1);
    }
  }

  return (apps || [])
    .map((app: Json) => appFrom(app, counts.get(app.metadata?.name) || 0))
    .sort((a: DevApp, b: DevApp) => a.label.localeCompare(b.label));
}

/** The Installations that are workspaces: the ones carrying this product's label. */
export async function listWorkspaceInstances(store: Store): Promise<Json[]> {
  requireAppsPlus(store);

  const instances = await store.dispatch('management/findAll', { type: APP_INSTANCE, opt: { force: true } });

  return (instances || []).filter((instance: Json) => !!instance.metadata?.labels?.[LABEL_WORKSPACE]);
}

/**
 * One workspace's Installation, asked for directly before asking the store for all of them.
 *
 * The store's `findAll` is a page's worth of AppInstances through the management cache, and on
 * a cold page it is slow enough to matter: a workspace whose namespace is not there yet - one
 * still coming up, or one whose cluster has gone - showed nothing at all until the third
 * five-second poll, seventeen seconds in, because that is when the list finally answered. One
 * object by name answers in tens of milliseconds, so it is asked first and the list is the
 * fallback.
 *
 * Bounded, and quiet on failure: a Rancher without Apps Plus, or one that did not answer, ends
 * up on the same path this always took.
 */
export async function workspaceInstance(store: Store, name: string): Promise<Json | null> {
  const direct = await devFetch(`/v1/${ APP_INSTANCE }s/${ name }`, { timeoutMs: 4000 }).catch(() => null);

  if (direct?.metadata?.labels?.[LABEL_WORKSPACE] === name) {
    return direct;
  }

  return (await listWorkspaceInstances(store)).find((instance: Json) => instance.metadata?.labels?.[LABEL_WORKSPACE] === name) || null;
}

/**
 * Make a workspace: one Installation of one App, on one cluster.
 *
 * The instance is named after the workspace, because that is what Apps Plus names the Bundle
 * after and what `${install}` resolves to inside the App's templates - so an App written for
 * this product can name its namespace `dev-${install}` and have it be the workspace's. The
 * namespace is also set explicitly, because Fleet's default namespace for a Bundle is what an
 * App's namespaced manifests land in when they name none.
 */
export async function createWorkspaceInstance(store: Store, name: string, appId: string, cluster: string, values: Record<string, unknown> = {}, target = cluster, annotations: Record<string, string> = {}): Promise<void> {
  requireAppsPlus(store);

  const namespace = `dev-${ name }`;
  // Whose it is, recorded now because now is the only time anything knows. An agent in this
  // workspace will later call the in-cluster API with no user attached to the request at all,
  // and this label is what lets that call be answered with this person's own credentials.
  // Empty when the principal cannot be read, which leaves the API exactly as it is today.
  const owner = await currentOwner().catch(() => '');
  const instance = await store.dispatch('management/create', {
    type:     APP_INSTANCE,
    metadata: {
      name,
      labels: {
        [LABEL_WORKSPACE]: name, [LABEL_APP]: appId, [LABEL_CLUSTER]: cluster, ...(owner ? { [LABEL_OWNER]: owner } : {}),
      },
      // Only when there are some, so an Installation made without them is written as it always was. A preview names
      // the Secret its token is kept in here (dev.rancher.io/values-secret), which the aggregator checks before it
      // writes that Secret (multi-user P1.7).
      ...(Object.keys(annotations).length ? { annotations: { ...annotations } } : {}),
    },
    spec: {
      app:              appId,
      namespace,
      // `cluster` is the management id everything here reads the cluster's API by; Fleet
      // targets by the Fleet cluster's name, which for a Rancher made in the sidebar is the
      // instance's own name. The same string for the local cluster.
      targets:          [{ clusterName: target }],
      // Told to the App as a value, for the reason rancherWorkspaceApp gives beside hostCluster.
      values:           { ...values, hostCluster: cluster },
      provisionCluster: { enabled: false },
    },
  });

  await instance.save();
}

/** The finalizer Apps Plus tears an Installation down under. dev-api's finishDeletes takes it off again. */
const CLEANUP_FINALIZER = 'appsplus.io/cleanup';

/**
 * Remove an Installation this product made, as the person, through ui-aggregator-api (step C4b):
 * `installations/<name>`, which the aggregator makes into the cleanup finalizer (when it is missing)
 * and the delete of that one AppInstance, and only of one carrying the product's labels for itself.
 * `viaSteve` is the delete as it was made before, used only while the aggregator is not there to ask;
 * a 403 is shown, and an Installation that is already gone is the apiserver's 404, shown too.
 */
export function removeInstallation(name: string, viaSteve: () => Promise<unknown>): Promise<unknown> {
  return uiAggKubeWriteOr({
    action:        `delete ${ UI_AGG_INSTALLATIONS }`,
    name,
    viaAggregator: () => devFetch(`${ clusterBase('local') }${ uiAggKubePath(UI_AGG_INSTALLATIONS, { name }) }`, { method: 'DELETE' }),
    viaSteve,
    note:          notePageWrite,
  });
}

/**
 * Put the cleanup finalizer on an Installation, whatever model the store handed back.
 *
 * Straight at the CRD through Rancher's proxy, as a JSON patch, because a merge patch cannot
 * add to a list without replacing it and this must not drop a finalizer somebody else owns.
 * Since C4b only on the road through Steve, which the aggregator's absence takes: the aggregator
 * puts the finalizer on itself.
 */
async function ensureCleanupFinalizer(name: string): Promise<void> {
  const url = `${ clusterBase(activeCluster()) }/apis/appsplus.io/v1alpha1/appinstances/${ name }`;
  const current = await devFetch(url).catch(() => null);
  const finalizers: string[] = current?.metadata?.finalizers || [];

  if (!current || finalizers.includes(CLEANUP_FINALIZER)) {
    return;
  }

  await devFetch(url, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/json-patch+json' },
    body:    JSON.stringify([{ op: 'add', path: '/metadata/finalizers', value: [...finalizers, CLEANUP_FINALIZER] }]),
  });
}

/**
 * Delete an Installation that is not a workspace, by name: the finalizer first and then the
 * DELETE, for the reasons deleteWorkspaceInstance gives. For the one shared Installation this
 * product makes that the sidebar must not list (rancher-master), which carries no workspace
 * label for workspaceInstance to find it by.
 */
export async function deleteInstance(name: string): Promise<void> {
  await removeInstallation(name, async() => {
    await ensureCleanupFinalizer(name).catch(() => null);
    await devFetch(`${ clusterBase(activeCluster()) }/apis/appsplus.io/v1alpha1/appinstances/${ name }`, { method: 'DELETE' });
  }).catch((e: Json) => {
    // devFetch throws a plain Error; a 404 is the one answer that means it is already done.
    if (!/not ?found|404/i.test(String(e?.message || e))) {
      throw e;
    }
  });
}

export async function deleteWorkspaceInstance(store: Store, name: string, missingIsFine = false): Promise<void> {
  const instance = await workspaceInstance(store, name);

  if (!instance) {
    if (missingIsFine) {
      return;
    }
    // Saying nothing was the bug: a delete that found no Installation returned as though it
    // had done the work, so the row stayed and nothing said why. It happens when the list this
    // was chosen from is older than the cluster - a tab whose socket has been down, most of
    // all - and the answer to that is to say so and let it be tried again.
    throw new Error(`Nothing was deleted: this dashboard cannot find an Installation called "${ name }" any more. Reload the page and try again.`);
  }

  // Since C4b through ui-aggregator-api (removeInstallation), which puts the cleanup finalizer on and
  // then deletes, as the person. What follows is the road through Steve, taken only while the
  // aggregator is not there to ask, and why it is shaped as it is.
  await removeInstallation(name, async() => {
    // Ask for the delete in a way that does not depend on Apps Plus's own model being loaded.
    //
    // `instance.remove()` is that model's method: it adds the `appsplus.io/cleanup` finalizer and
    // then deletes, which is what makes the teardown happen in order. But `appsPlusAvailable`
    // above only checks that the CRD *schemas* exist - which they do whether or not that
    // extension's bundle ever loaded - so `findAll` can hand back a generic Steve resource whose
    // `remove` is the base class's plain DELETE. On a workspace that path leaves no finalizer and
    // no deletionTimestamp, which is exactly the state repeatedly reported here: the row does not
    // go, nothing is recorded against the object, and no error is raised because nothing failed.
    //
    // So the finalizer is put on directly first, and only then is the delete asked for. Two plain
    // requests this extension can make on its own; dev-api does the teardown afterwards and takes
    // the finalizer off (finishDeletes). If the real model is loaded this is what it would have
    // done anyway, and adding a finalizer that is already there is a no-op.
    await ensureCleanupFinalizer(name).catch(() => null);

    // The DELETE itself. A plain object read straight from the API has no `remove` (every delete
    // failed with "a.remove is not a function" when that changed), so the store model's method is
    // used only when there is one.
    if (typeof instance.remove === 'function') {
      await instance.remove();
    } else {
      await devFetch(`${ clusterBase(activeCluster()) }/apis/appsplus.io/v1alpha1/appinstances/${ name }`, { method: 'DELETE' });
    }
  });

  // Seen through: the Installation is gone once dev-api's finishDeletes has found its Bundles gone and
  // let the finalizer go. Only waited for here. This page released it too, with the Apps Plus model's
  // releaseWhenEmpty, until step 11 left releasing every Installation that provisions no cluster to
  // dev-api alone: two parties driving one finalizer is a race neither needs.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!await store.dispatch('management/find', { type: APP_INSTANCE, id: name, opt: { force: true } }).catch(() => null)) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

/**
 * Render any Rancher whose Bundle is missing, or whose App has changed underneath it.
 *
 * The browser's own share of rendering since step 11: the Installations that provision a cluster
 * (render-core.mjs, rendersInBrowser), which are the Ranchers the sidebar makes, because only the Apps
 * Plus model writes a provisioning cluster and tears it down. Every other Installation - every
 * workspace, preview and share - is dev-api's to render, when it is made and whenever its App or its
 * spec changes; it stamps what it rendered from, and this sweep no longer renders those again in every
 * open tab, which is how one Bundle had two renderers and a pod restarted in the middle of its setup.
 */
export async function reconcileUnrendered(store: Store): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  let instances: Json[] = [];
  let apps: Json[] = [];

  try {
    // The Ranchers the sidebar makes (ranchers.ts): a Rancher whose bundle was removed to re-render it
    // from a changed App sat unrendered for good while only workspaces were looked at. The sweep's old
    // scope, the product's own Installations, narrowed to the ones the browser still renders.
    //
    // The store's list, which it keeps current by watching: a forced LIST on every sweep, here and
    // in releaseTerminating, read again what the watch had already said.
    const all: Json[] = await store.dispatch('management/findAll', { type: APP_INSTANCE });

    instances = (all || []).filter((instance: Json) => rendersInBrowser(instance) && (!!instance.metadata?.labels?.[LABEL_WORKSPACE] || instance.metadata?.labels?.['dev.rancher.io/kind'] === 'rancher'));
    if (!instances.length) {
      return;
    }
    apps = await store.dispatch('management/findAll', { type: APP }).catch(() => []) || [];
    await store.dispatch('management/findAll', { type: 'fleet.cattle.io.bundle' });
  } catch {
    return;
  }

  const definitions = new Map<string, string>();

  for (const app of apps) {
    definitions.set(app.metadata?.name || '', app.metadata?.annotations?.[DEFINITION_STAMP] || '');
  }

  for (const instance of instances) {
    if (instance.metadata?.deletionTimestamp) {
      continue;
    }
    if (!instance.bundle) {
      // Same rule as rerenderIfStale below: a render that threw is not a render, and stamping it
      // would be a promise that it had happened.
      try {
        await instance.reconcile();
      } catch (e: any) {
        note('render', `${ instance.metadata?.name } could not be rendered`, String(e?.message || e).slice(0, 200));
        continue;
      }
      await stampRendered(instance, definitions.get(instance.spec?.app || '') || '');
      continue;
    }
    await rerenderIfStale(instance, definitions.get(instance.spec?.app || '') || '');
  }
}

/**
 * Which definition an Installation's Bundle was rendered from.
 *
 * The App carries a fingerprint of the definition it holds (DEFINITION_STAMP), and rendering is
 * the only thing that copies that definition into a Bundle. Recording it here is what lets the
 * next poll notice that the two have parted company. render-core.mjs's, since dev-api stamps it
 * too on what it renders (step 11).
 */
export { RENDERED_FROM };

async function stampRendered(instance: Json, stamp: string): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  if (!stamp || instance.metadata?.annotations?.[RENDERED_FROM] === stamp) {
    return;
  }
  instance.metadata.annotations = { ...(instance.metadata.annotations || {}), [RENDERED_FROM]: stamp };
  await instance.save().catch(() => {});
}

/**
 * Re-render an Installation whose App has changed underneath it.
 *
 * A Bundle is rendered once, when the Installation is made, and nothing rendered it again: an
 * App edited afterwards - a new mount, a new environment variable, a package the pod needs -
 * reached workspaces made after the edit and no others. Worse than merely stale: the extension
 * moved a workspace's tree to /workspaces/<name> and the running pods kept the old mount, so
 * the pane started in a directory the seed could not even write to, and the conversation opened
 * on an EACCES instead of a checkout. Nothing in the product said why, because as far as every
 * object was concerned the App was correct and the Bundle was healthy.
 *
 * So a render records the fingerprint it rendered, and a poll that finds a different one on the
 * App renders again. This restarts the workspace's pod, which is the honest cost of the App
 * having changed - and it happens once per change rather than once per poll, because the
 * fingerprint is written back.
 *
 * Rancher instances are rendered too, and that is a deliberate reversal.
 *
 * This used to skip them - "a Rancher instance is somebody's cluster, and re-rendering that on a
 * definition edit is a bigger promise than this makes" - which sounds careful and had the
 * opposite effect. It meant a fix to the App could not reach an instance built from it, ever, by
 * any route. A defect that killed the parent's cluster agent on every instance from its first
 * minute survived for weeks behind that rule, and the only remedy left was to delete somebody's
 * Rancher and build another.
 *
 * What makes it safe enough to do is what the rule was afraid of, measured rather than assumed:
 * the fingerprint fires once per definition change, not once per poll; Fleet applies the release
 * in place; and a Deployment whose content has not changed is not restarted by re-applying it.
 * A definition edit that DOES change the Deployment will roll the instance's Rancher - which is
 * the honest cost of having changed it, and is the same cost every workspace already pays.
 *
 * Since step 11 only a Rancher comes here (reconcileUnrendered): dev-api renders every workspace
 * again on the same kind of fingerprint, once per change, and no tab does.
 */
async function rerenderIfStale(instance: Json, stamp: string): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  const rendered = instance.metadata?.annotations?.[RENDERED_FROM] || '';

  if (!stamp) {
    return;
  }
  // Nothing recorded means it was rendered before this existed, which is exactly the set of
  // Installations known to be stale - the App has moved on several times since. They are
  // re-rendered once, on the first poll after this ships, and stamped; every poll after that is
  // a comparison and nothing more.
  // The definition, not the version that wrote it. The stamp is `<version>|<fingerprint>`
  // and comparing the whole of it re-rendered every workspace - a pod restart each - on every
  // publish, definition changed or not; ten publishes in a day was ten restarts of every
  // conversation's workspace, and a "this workspace may have been deleted" banner each time.
  if (fingerprintOf(rendered) === fingerprintOf(stamp)) {
    if (rendered !== stamp) {
      await stampRendered(instance, stamp);
    }

    return;
  }
  // A Rancher made before its administrators were its creator's and the settings' (it has no `creator`) took the
  // creator from the App, which no longer names anyone: rendered again, nobody could log in with GitHub. It keeps
  // the Bundle it has until its values say who its admins are (instanceNeedsCreator).
  if (instanceNeedsCreator(instance)) {
    note('render', `${ instance.metadata?.name } is not rendered again`, 'It predates per-creator admins: set its creator, githubClientId, adminPrincipals and adminUsers values first.');

    return;
  }
  /*
   * Stamped only if it actually rendered.
   *
   * This was `reconcile().catch(() => {})` followed by an unconditional stamp, so a render that
   * threw was recorded as done and never tried again. An instance is how that was found: the App
   * reached the cluster, the instance was stamped `0.3.491|5943fbd0` within seconds, and its
   * Bundle was still the one generated two days earlier - the one object the whole fix depended
   * on, marked delivered and never retried.
   *
   * The error is also no longer swallowed in silence: it goes to the install log that Settings
   * shows, because "it silently did nothing" is the hardest kind of failure to find and this one
   * cost an evening.
   */
  try {
    await instance.reconcile();
  } catch (e: any) {
    note('render', `${ instance.metadata?.name } could not be rendered`, String(e?.message || e).slice(0, 200));

    return;
  }
  await stampRendered(instance, stamp);
}

/** A rancher-single Installation from before its values carried its creator and admins: rendering it again would lock its people out. */
export function instanceNeedsCreator(instance: Json): boolean {
  return instance?.spec?.app === 'rancher-single' && !instance?.spec?.values?.creator;
}

function fingerprintOf(stamp: string): string {
  const at = stamp.indexOf('|');

  return at >= 0 ? stamp.slice(at + 1) : stamp;
}

/**
 * Finish any deletion of a Rancher that was left half-done.
 *
 * Deleting an Installation is two steps, and only the first is Kubernetes': the cleanup finalizer
 * goes on and the delete is asked for, and then something has to tear the Bundles and the cluster
 * down and take the finalizer off again. For every Installation that provisions no cluster that is
 * dev-api's finishDeletes. A Rancher's is left to the browser, because its teardown is the Apps Plus
 * model's (`releaseWhenEmpty()` waits for the provisioned cluster to go too), and releasing it anywhere
 * else would leave that cluster behind. Until step 11 this released every product Installation, in
 * every tab, beside dev-api doing the same: two drivers of one finalizer.
 *
 * The problem this was written for: the only driver was a 40-attempt loop inside the delete itself.
 * Anything that ended that loop early left the Installation Terminating for good: teardown taking
 * longer than the two minutes it waits, the tab being closed, a navigation away from the page, or any
 * throw on the way round. So it is driven from the sidebar's own poll, beside the reconcile, because a
 * delete that needs one more pass and a render that needs one are the same kind of unfinished business.
 */
export async function releaseTerminating(store: Store): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  let instances: Json[] = [];

  try {
    // The store's watched list, as reconcileUnrendered reads it.
    const all: Json[] = await store.dispatch('management/findAll', { type: APP_INSTANCE });

    instances = (all || []).filter((instance: Json) => (
      !!instance.metadata?.deletionTimestamp && rendersInBrowser(instance) && typeof instance.releaseWhenEmpty === 'function'
    ));
    if (!instances.length) {
      return;
    }
    // The Bundles have to be loaded for the emptiness check to mean anything.
    await store.dispatch('management/findAll', { type: 'fleet.cattle.io.bundle' });
  } catch {
    return;
  }

  for (const instance of instances) {
    // One pass each per poll. It returns false while there is still something to tear down, and
    // the next poll picks it up again - which is what makes this a driver rather than a retry.
    await instance.releaseWhenEmpty().catch(() => false);
  }
}

// ── The App every Rancher gets ──────────────────────────────────────────────────────────────
//
// What the built-in `rancher` template used to make, as an App: a rancher/dashboard checkout
// with its dependencies installed and the dev server running, pointed at the Rancher this
// cluster belongs to. Created if missing, so a fresh cluster has a template on day one, and
// left alone afterwards, so somebody who edits it in Apps Plus keeps their edits. Everything
// in it is one YAML file with ${values} in it, which is the whole point: it is edited where
// every other App is.

const WORKSPACE_SCRIPT = [
  'set -e',
  // Force every apt in this pod onto IPv4, before anything runs one. The node has no working
  // IPv6 route to the Debian mirror, so an `apt-get update` left to its own devices resolves an
  // IPv6 address and hangs on it for minutes - holding the apt lock the whole time. Two things
  // then race for that lock on boot: this script's ffmpeg install below, and terminal-tools.sh's
  // tmux install (backgrounded on the next line). Whichever loses gets "Could not get lock" and,
  // because the lists were never fetched, "Unable to locate package" - which is how a workspace
  // came up with no tmux, so shell.sh could not open a pane and the conversation never started.
  // One IPv4 line fixes both, at the source; the lock timeouts below are the belt to its braces.
  "mkdir -p /etc/apt/apt.conf.d && printf 'Acquire::ForceIPv4 \"true\";\\nAcquire::Retries \"3\";\\n' > /etc/apt/apt.conf.d/99dev-ipv4",
  // WS is this workspace's tree, at the path both pods have it at. `${install}` is Apps Plus's
  // substitution, so the App names the directory after the workspace when it renders.
  'WS=/workspaces/${install}',
  'mkdir -p $WS/.home',
  'chown node:node $WS $WS/.home 2>/dev/null || true',
  '[ -f $WS/.owned ] || (chown -R node:node $WS 2>/dev/null; touch $WS/.owned)',
  // The browser mounts .a11y/opt and .a11y/init as subPaths, and the kubelet creates a missing
  // subPath directory as root - which is the pod that came up with the seed unable to write the
  // accessibility scripts into it (EACCES in layout.mjs) and a browser with an empty /opt/a11y.
  // Make them here, as node, before the seed runs.
  'mkdir -p $WS/.a11y/opt $WS/.a11y/init && chown -R node:node $WS/.a11y 2>/dev/null || true',
  // What every workspace on this node shares instead of keeping its own copy: the yarn cache,
  // the Cypress binaries, the npm cache, and the node_modules templates the checkout below is
  // hard-linked from. Measured per workspace before this: Cypress 813 MB, yarn 749 MB, and a
  // gigabyte of node_modules - which is most of a workspace's 3 GB.
  //
  // One level of chown, not -R: the templates are large, and their files already belong to the
  // node user because a hard link has no ownership of its own.
  'SHARED=/workspaces/.shared',
  'mkdir -p $SHARED/yarn $SHARED/cypress $SHARED/npm $SHARED/template && chown node:node $SHARED $SHARED/yarn $SHARED/cypress $SHARED/npm $SHARED/template 2>/dev/null || true',
  // TOOLS_NO_CLAUDE: the conversations run in the agent pod and reach this one through a tunnel,
  // so a claude here is 400 MB of hostPath (816 MB once it has taken an update) that nothing
  // executes. tmux, kubectl and the rest still install.
  '[ -f /seed/terminal-tools.sh ] && (TOOLS_NO_CLAUDE=1 HOME_DIR=$WS/.home /bin/sh /seed/terminal-tools.sh >$WS/.terminal-tools.log 2>&1 &) || true',
  // What a recording and a CI-style check need and the image lacks: ffmpeg (browser.mjs
  // record), jq, lsof and ss. Root's to install and the rootfs is the pod's, so on every boot,
  // in the background so the dev server is not a minute later for it. The lock timeout lets this
  // wait for terminal-tools.sh's tmux install rather than colliding with it.
  '(command -v ffmpeg >/dev/null 2>&1 && command -v lsof >/dev/null 2>&1) || (apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq ffmpeg jq lsof iproute2 >$WS/.apt.log 2>&1 &) || true',
  `exec setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh -c '${ [
    'set -e',
    'WS=/workspaces/${install}',
    'SHARED=/workspaces/.shared',
    'export HOME=$WS/.home',
    'export YARN_CACHE_FOLDER=$SHARED/yarn CYPRESS_CACHE_FOLDER=$SHARED/cypress npm_config_cache=$SHARED/npm PLAYWRIGHT_BROWSERS_PATH=$SHARED/playwright',
    // `\${repo}` and `\${port}` are Apps Plus's to substitute when the App is rendered, so
    // they are written as text here rather than interpolated.
    //
    // init + fetch, not `git clone`, because clone refuses a non-empty directory and this one is
    // not reliably empty: the agent seed writes the workspace's `.claude` (skills, rules) into
    // the checkout, and if that lands first - it is a separate trigger racing this boot - a clone
    // would fail and leave the pod serving nothing. Fetching into the dir git-inits works whatever
    // is already there; `checkout -f` lays the tracked files over the top and leaves the seed's
    // untracked ones (which `.git/info/exclude` keeps out of status anyway).
    // The node's own copy of the history, when there is one: /workspaces/.store/git/dashboard.git
    // is a full mirror kept by the agent pod (seed/agent/git-store.sh). Attaching to it before
    // the fetch is what makes a checkout cost nothing - the objects are already on this disk, so
    // the fetch copies refs rather than 130 MiB of packs, and it is local, so a new workspace no
    // longer waits on GitHub for its code. Measured on the seven workspaces migrated onto it:
    // 877 MiB of .git became 15 MiB.
    'STORE=/workspaces/.store/git/dashboard.git',
    /*
     * The store holds ONE repository - rancher/dashboard - and the fast path below fetches from
     * it and checks out ITS default branch, whatever `repo` says. The leased App has had this
     * guard since a workspace could be for another repository at all (lte.ts); this one had
     * not, so the all-in-one App was the way to get dashboard's master checked out into a
     * workspace whose `origin` points somewhere else - a workspace that cannot review the pull
     * request it was made for and does not say so. Now that POST /workspaces can name a
     * repository and can be told to use this App, that was one request away.
     *
     * Matched on the repository's name rather than the whole path, because the dashboard is
     * cloned from a fork as often as from upstream (`<login>/dashboard`) and both are the
     * same history.
     */
    'case "${repo}" in */dashboard) SAME_REPO=yes ;; *) SAME_REPO=no ;; esac',
    '[ -d $WS/dashboard/.git ] || [ ! -d $STORE ] || [ "$SAME_REPO" = no ] || ( mkdir -p $WS/dashboard/.git && cd $WS/dashboard && git init -q && mkdir -p .git/objects/info && echo $STORE/objects > .git/objects/info/alternates && { git remote add origin https://github.com/${repo} 2>/dev/null || true; } && D=$(git --git-dir=$STORE symbolic-ref --short HEAD 2>/dev/null || echo master) && git fetch --no-tags -q $STORE "+refs/heads/*:refs/remotes/origin/*" && git checkout -f -B "$D" "refs/remotes/origin/$D" )',
    // And the way it has always worked, for the first workspace on a node that has no store yet,
    // or one whose store could not be read. Shallow, because without a store beside it the thing
    // that matters is how fast one branch arrives.
    '[ -d $WS/dashboard/.git ] || ( mkdir -p $WS/dashboard && cd $WS/dashboard && git init -q && { git remote add origin https://github.com/${repo} 2>/dev/null || true; } && D=$(git ls-remote --symref origin HEAD | sed -n "s@^ref: refs/heads/\\(.*\\)[[:space:]]HEAD@\\1@p") && git fetch --depth 1 origin "$D" && git checkout -f -B "$D" FETCH_HEAD )',
    'cd $WS/dashboard',
    // node_modules, from a template of the same lockfile if the node already has one.
    //
    // `cp -al` links rather than copies, which is how the share build already stages a worktree:
    // the files are the same inodes, so a second workspace's node_modules costs directory entries
    // and nothing else. Nothing here patches installed packages in place (the repo has no
    // patch-package step), and yarn replaces a file rather than editing it, so a workspace that
    // does install later breaks its own links and leaves the template alone.
    //
    // Keyed by the lockfile's hash, so a template is only ever used by a checkout that would
    // have installed exactly it.
    'H=$(sha1sum yarn.lock 2>/dev/null | cut -c1-12)',
    '[ -n "$H" ] && [ ! -d node_modules ] && [ -d $SHARED/template/$H/node_modules ] && cp -al $SHARED/template/$H/node_modules node_modules && touch .install-done || true',
    '[ -f .install-done ] || (yarn install --mutex file:$SHARED/yarn/.mutex --network-timeout 600000 && touch .install-done)',
    // And the first workspace to install a given lockfile leaves the template behind for the
    // next one. Also links, so it costs nothing until the workspace that made it is deleted.
    '[ -n "$H" ] && [ -d node_modules ] && [ ! -d $SHARED/template/$H ] && (mkdir -p $SHARED/template/$H && cp -al node_modules $SHARED/template/$H/node_modules || rm -rf $SHARED/template/$H) || true',
    // The per-workspace copies these replace, reclaimed once. Before the install, so nothing is
    // reading them, and only the ones this App made - an agent's own directories are its own.
    // The claude install goes with them: TOOLS_NO_CLAUDE stops the next one, and this removes
    // the 412 MB (a version, twice that after an update) that workspaces installed before the
    // conversations moved to the agent pod.
    'rm -rf $WS/.yarn-cache $WS/.home/.cache/Cypress $WS/.home/.local/share/claude $WS/.home/.local/bin/claude 2>/dev/null || true',
    // An earlier App wrote its config over the checkout's vue.config.js; a checkout that boot
    // left behind gets the repository's file back. A clean tree is a no-op.
    'git update-index --no-skip-worktree vue.config.js 2>/dev/null || true',
    'git checkout -- vue.config.js 2>/dev/null || true',
    'exec /bin/bash /dev-config/serve.sh ${port}',
  ].join(' && ') }'`,
].join(' && ');

/**
 * The same boot as uid 1000, once this release names a workspace image (multi-user P1.9b and P1.12b, as lte.ts has
 * it): the uid 1000 half of WORKSPACE_SCRIPT with no setpriv. The image has ffmpeg, jq, lsof, ss, tmux and kubectl,
 * dev-api makes `.shared` (P1.9a), and the init container tree-owner gives the tree to uid 1000, makes the
 * subPaths the browser mounts, and makes the first checkout out of the node's store.
 */
const WORKSPACE_SCRIPT_NONROOT = [
  'set -e',
  'WS=/workspaces/${install}',
  'SHARED=/workspaces/.shared',
  'export HOME=$WS/.home',
  'export YARN_CACHE_FOLDER=$SHARED/yarn CYPRESS_CACHE_FOLDER=$SHARED/cypress npm_config_cache=$SHARED/npm PLAYWRIGHT_BROWSERS_PATH=$SHARED/playwright',
  TREE_GITHUB_CHECKOUT,
  'cd $WS/dashboard',
  ...TREE_MODULES,
  'rm -rf $WS/.yarn-cache $WS/.home/.cache/Cypress $WS/.home/.local/share/claude $WS/.home/.local/bin/claude 2>/dev/null || true',
  'git update-index --no-skip-worktree vue.config.js 2>/dev/null || true',
  'git checkout -- vue.config.js 2>/dev/null || true',
  'exec /bin/bash /dev-config/serve.sh ${port}',
].join(' && ');

/** tree-owner's script for the all-in-one pod: the browser container mounts these subPaths of the tree. */
const WORKSPACE_TREE_OWNER = treeOwnerScript(['.a11y/opt', '.a11y/init']);

/**
 * The dev server, supervised: the container's process is this loop, not the server.
 *
 * The harness's project container ran nothing in particular; its agents started a dev server
 * when a skill wanted one, on 8005, and stopped it when they were done. Here the server is
 * already running for them, and the pod must survive whatever they do to it: a skill that
 * kills what is on 8005 to start its own, a branch switch that crashes the compiler, an OOM.
 * When the pod's main process was the server itself, each of those restarted the container
 * and took every conversation's tmux with it, mid-review.
 *
 * So the server is restarted when it exits, and left alone while something else holds the
 * port: an agent that started its own server gets the port until it is done, and this one
 * comes back afterwards. The config is passed by path rather than written over the checkout's
 * (see workspace-config.ts), so the tree is the repository's and stays that way.
 */
const WORKSPACE_SERVE = [
  '#!/bin/bash',
  'PORT=${1:-8005}',
  // The workspace's tree: the boot script runs this from the checkout, so its parent is the
  // tree, and that is where the server's log and the retarget file live.
  'WS=${WS:-$(dirname "$PWD")}',
  'RETARGET=$WS/.dev-server.env',
  'LOG=$WS/.dev-server.log',
  'echo "$PORT" > $WS/.dev-server.port 2>/dev/null || true',
  // Exported: the server runs in a shell of its own below, and reads these there.
  'export PORT WS RETARGET LOG IONICE',
  'held() { node -e "require(\'net\').connect(Number(process.argv[1]),\'127.0.0.1\').on(\'connect\',()=>process.exit(0)).on(\'error\',()=>process.exit(1))" "$PORT" 2>/dev/null; }',
  // Not all at once. Rancher's embedded k3s runs beside these servers, and when it restarts,
  // every workspace's pod restarts with it and every webpack compiles at the same moment: a
  // dozen of them on twelve cores, k3s's controllers fail to renew their lease ("context
  // deadline exceeded"), k3s exits, Rancher restarts - and the herd forms again. Seven times in
  // twelve hours. So a server waits, with a little jitter so they do not all wake together,
  // while the node's one-minute load is above what the cores can carry; a slower first page
  // is the better failure by a long way.
  'CORES=$(nproc 2>/dev/null || echo 4)',
  'gate() { load=$(cut -d. -f1 /proc/loadavg 2>/dev/null || echo 0); [ "$load" -le $(( CORES * 3 / 2 )) ]; }',
  // One dev server per pod, whoever started it. A second webpack is another two gigabytes and
  // more at every rebuild, and the pod's limit is five: an agent that started its own server on
  // another port - to point it at a different Rancher, usually - had the container OOM-killed
  // under both of them, four times in a quarter of an hour, and every command its conversation
  // ran in here died with it. So this one stands down while another is running and comes back
  // when it is gone. (The agent has `dev-server --api URL` to retarget this one instead.)
  //
  // Only node processes, by their command line: a shell or a grep that merely mentions the
  // server would otherwise count, and stop this one for nothing. Either kind, webpack or Vite
  // (DEV_SERVER_PROCESS). Ours is the one in the process group the server was started in.
  // Stopped on purpose, and it stays stopped. A workspace whose PR is up for review has
  // nothing to serve, and a webpack holding two gigabytes for nobody is the most expensive
  // idle thing on the node - so `dev-server stop` (or the button on the page, which runs it)
  // writes this file and the supervisor stands down until it goes. Spelled as a file rather
  // than a signal because the supervisor outlives any one command, and because the state has
  // to survive the pod restarting.
  'PAUSED=$WS/.dev-server.off',
  `servers() { pgrep -f "${ DEV_SERVER_PROCESS }" 2>/dev/null; }`,
  'foreign() { local p; for p in $(servers); do [ "$(ps -o pgid= -p "$p" 2>/dev/null | tr -d " ")" = "$SERVER" ] || echo "$p"; done; }',
  'SERVER=""',
  'stop_ours() { if [ -n "$SERVER" ]; then kill -TERM -- -"$SERVER" 2>/dev/null; wait "$SERVER" 2>/dev/null; SERVER=""; fi; }',
  'trap "stop_ours; exit 0" TERM INT',
  'while :; do',
  '  if [ -f "$PAUSED" ]; then [ -n "$SERVER" ] && stop_ours; [ -z "$SAID_OFF" ] && { echo "[workspace] the dev server is stopped ($PAUSED); remove that file or run dev-server start"; SAID_OFF=1; }; sleep 10; continue; fi',
  '  SAID_OFF=""',
  '  if held || [ -n "$(foreign)" ]; then sleep 10; continue; fi',
  '  sleep $(( RANDOM % 20 ))',
  '  waited=0',
  '  while ! gate && [ "$waited" -lt 300 ]; do [ "$waited" -eq 0 ] && echo "[workspace] the node is busy; waiting to start the dev server"; sleep 10; waited=$((waited + 10)); done',
  // Below the cluster's own processes: a compile that takes every core has taken k3s down
  // with it on a busy node, and a slow first page is the better failure. ionice too, where
  // the image has it: etcd's fsyncs are what a slow disk stalls first.
  '  IONICE=""; command -v ionice >/dev/null 2>&1 && IONICE="ionice -c 3"',
  // What the server runs against can be changed without a new pod: `dev-server --api URL`
  // (layout.mjs) writes the retarget file and this restarts onto it. The file is read in the
  // server's own shell, so its API/RANCHER_URL replace the pod's for the server alone.
  //
  // setsid, so the server and everything it starts are one process group that a stop can
  // signal as a whole; tee, so the log is in the tree for `dev-server logs` as well as in the
  // pod's own. The log starts over with each server.
  //
  // Which server, webpack or Vite, is dev-server.sh's to say each time it starts one
  // (workspace-config.ts, WORKSPACE_DEV_SERVER), and it exits when a branch switch changes the
  // answer, which this loop takes as any other exit.
  '  STAMP=$(stat -c %Y "$RETARGET" 2>/dev/null || echo 0)',
  '  [ -f "$RETARGET" ] && echo "[workspace] the dev server runs against $(grep "^API=" "$RETARGET" | cut -d= -f2-) (see $RETARGET)"',
  '  setsid bash -c \'if [ -f "$RETARGET" ]; then set -a; . "$RETARGET"; set +a; fi; nice -n 15 $IONICE /bin/bash /dev-config/dev-server.sh "$PORT" 2>&1 | tee "$LOG"\' &',
  '  SERVER=$!',
  // `sleep & wait`, not `sleep`: a trap runs once the foreground command returns, and a
  // stop that waited out the sleep left the server running for the check that followed.
  '  while kill -0 "$SERVER" 2>/dev/null; do',
  '    sleep 10 & wait $!',
  '    if [ -f "$PAUSED" ]; then echo "[workspace] the dev server was stopped; standing down"; stop_ours; continue 2; fi',
  '    if [ -n "$(foreign)" ]; then echo "[workspace] another dev server is running in this pod; stopping the supervised one until it is gone (two exceed the pod\'s memory)"; stop_ours; sleep 10; continue 2; fi',
  '    if [ "$(stat -c %Y "$RETARGET" 2>/dev/null || echo 0)" != "$STAMP" ]; then echo "[workspace] the dev server\'s target changed; restarting it"; stop_ours; continue 2; fi',
  '  done',
  '  SERVER=""',
  '  echo "[workspace] the dev server exited; starting it again in 5s"',
  '  sleep 5',
  'done',
  '',
].join('\n');

function yamlBlock(text: string, indent: number): string {
  const pad = ' '.repeat(indent);

  return text.split('\n').map((line) => (line ? pad + line : line)).join('\n');
}

export function rancherWorkspaceApp(released: string = WORKSPACE_IMAGE_RELEASED): Json {
  const nonroot = !!released;
  const tree = treeVolumes('${install}', { pvc: false });
  const labels = [
    `    ${ LABEL_WORKSPACE }: \${install}`,
    `    ${ LABEL_APP }: \${app}`,
    `    ${ LABEL_CLUSTER }: \${hostCluster}`,
  ].join('\n');

  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: DEFAULT_APP, labels: { [APP_KIND_LABEL]: APP_KIND_WORKSPACE } },
    spec:       {
      description: 'The dev tools, pointed at a Rancher: a rancher/dashboard checkout with its dependencies installed and the dev server running against the Rancher it is told to. The first start is minutes: a clone, a yarn install and a first compile.',
      // `port` is a number on purpose: Apps Plus emits a declared number bare and a declared
      // string quoted, and a Service port that arrives as "8005" is one the apiserver refuses.
      // `hostCluster` is where the workspace runs; it is a value rather than the `${cluster}`
      // built-in because that built-in is the cluster an Installation *provisions*, which for
      // one that provisions nothing resolves to the Installation's own name.
      values:      {
        repo:        'rancher/dashboard',
        port:        8005,
        // What the browser container installs for accessibility work, and what it calls the
        // tier it is on. `a11y tier` changes them on the Deployment; these are the defaults a
        // new workspace starts with - the AT-SPI bridge and speech, which is what showing a
        // screen-reader fix needs. See the workspace's `a11y` command.
        a11yTier:    'speech',
        a11yPackages: 'at-spi2-core|dbus-x11|gir1.2-atspi-2.0|python3-gi|python3-pyatspi|espeak-ng|speech-dispatcher|speech-dispatcher-espeak-ng|pulseaudio-utils|sox|xdotool|x11-apps',
        // The dashboard's dev server serves TLS (its own vue.config.js), which is what the
        // browser sidecar opens; the service proxy has to be told to speak it too, or every
        // "is it up yet" from the workspace page is a 503 and the Browser tab never appears.
        scheme:      'https',
        // The workspace image once this release names one, which the uid 1000 template needs; node:24 until.
        image:       nonroot ? released : 'node:24',
        hostCluster: 'local',
        // The Rancher the checkout's dev server talks to. The default is the Rancher this
        // cluster belongs to - `$(NODE_IP)` is the node's address, expanded by Kubernetes in
        // the env, because this cluster is k3s inside the Rancher container. A team's shared
        // Rancher goes here instead when the infrastructure is kept apart from the tools. Not
        // an empty string: Apps Plus drops an empty default and its label with it.
        rancherUrl:  'https://$(NODE_IP)',
      },
      valueLabels: {
        repo:        'GitHub repository to clone',
        port:        'Port the dev server listens on',
        scheme:      'http or https',
        a11yTier:    'Accessibility tier the browser starts on: off, atspi, speech or orca',
        a11yPackages: 'What the browser installs for that tier (pipe separated)',
        image:       'Container image',
        hostCluster: 'Cluster the workspace runs on',
        rancherUrl:  'Rancher the dev server points at',
      },
      templates: [
        {
          name:    'namespace.yaml',
          content: [
            'apiVersion: v1',
            'kind: Namespace',
            'metadata:',
            '  name: ${namespace}',
            '  labels:',
            labels,
            '  annotations:',
            `    ${ WORKSPACE_PORT_ANNOTATION }: "\${port}"`,
            `    ${ WORKSPACE_SCHEME_ANNOTATION }: \${scheme}`,
            '',
          ].join('\n'),
        },
        {
          name:    'rbac.yaml',
          content: [
            'apiVersion: v1',
            'kind: ServiceAccount',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: dev-workspace',
            '---',
            'apiVersion: rbac.authorization.k8s.io/v1',
            'kind: RoleBinding',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: dev-workspace',
            'roleRef:',
            '  apiGroup: rbac.authorization.k8s.io',
            '  kind: ClusterRole',
            '  name: edit',
            'subjects:',
            '  - kind: ServiceAccount',
            '    name: dev-workspace',
            '    namespace: ${namespace}',
            '',
          ].join('\n'),
        },
        {
          name:    'config.yaml',
          content: [
            'apiVersion: v1',
            'kind: ConfigMap',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: dev-workspace-config',
            'data:',
            '  vue.config.js: |',
            yamlBlock(WORKSPACE_VUE_CONFIG, 4),
            '  vite.config.mjs: |',
            yamlBlock(WORKSPACE_VITE_CONFIG, 4),
            '  dev-server.sh: |',
            yamlBlock(WORKSPACE_DEV_SERVER, 4),
            '  serve.sh: |',
            yamlBlock(WORKSPACE_SERVE, 4),
            // vue-cli decides whether a config file is ESM from the nearest package.json above
            // it, and dies when there is none; this is that package.json.
            '  package.json: |',
            '    {"name": "dev-workspace-config", "private": true}',
            '',
          ].join('\n'),
        },
        {
          name:    'deployment.yaml',
          content: [
            'apiVersion: apps/v1',
            'kind: Deployment',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            '    app: ${namespace}',
            labels,
            'spec:',
            '  replicas: 1',
            '  selector:',
            '    matchLabels:',
            '      app: ${namespace}',
            '  strategy:',
            '    type: Recreate',
            '  template:',
            '    metadata:',
            '      labels:',
            '        app: ${namespace}',
            yamlBlock(labels, 4),
            // A ConfigMap that changes under a running pod changes nothing in it: the boot script
            // has run and the supervisor is the old loop, and a Deployment whose template is the
            // same rolls nothing. So the scripts' hash is on the template, and a definition that
            // changes them is a pod that restarts onto them - which is what the fingerprint
            // re-render was taken to do, and did not.
            //
            // Not dev-server.sh or vite.config.mjs: they are read from the mounted ConfigMap each
            // time a server starts, and the kubelet updates that mount in place, so a change to
            // them reaches the pod at its next server start without restarting the pod.
            '      annotations:',
            `        dev.rancher.io/config: ${ definitionVersion((nonroot ? WORKSPACE_TREE_OWNER + WORKSPACE_SCRIPT_NONROOT : WORKSPACE_SCRIPT) + WORKSPACE_SERVE + WORKSPACE_VUE_CONFIG) }`,
            '    spec:',
            '      serviceAccountName: dev-workspace',
            ...(nonroot ? ['      initContainers:', ...treeOwnerContainer(tree, 8, WORKSPACE_TREE_OWNER)] : []),
            '      containers:',
            '        - name: workspace',
            '          image: ${image}',
            ...(nonroot ? NONROOT_SECURITY.map((line) => `          ${ line }`) : []),
            // What one workspace may take from the node. Without a limit a dev server was 2 GB
            // and every core it could find, times nine workspaces, on the node that also runs
            // Rancher's own k3s - which is what kept starving it. The CPU limit is two cores,
            // which a compile uses and a conversation's commands never notice.
            //
            // The memory limit was 5Gi, which is one node process and no room for a second.
            // A workspace runs the supervised dev server at 4 GB of heap (NODE_OPTIONS below)
            // and then an agent runs something else in the same container: `yarn type-check`
            // asks for 8 GB of heap by itself in this repo's own scripts, and a production
            // build asked for in-pod (when no builder job can be created) wants about as much.
            // Either one took the container over the limit and the kernel killed it - which
            // kills the dev server, the agent's shell and everything it was in the middle of,
            // and is what "we seem to OOM a lot" was.
            //
            // 12Gi is the arithmetic: 4 GB of dev server and 8 GB of build or type-check in
            // the same container, which is the pair that kept dying. It is also what the build
            // sidecar already gets for the same work, so nothing here is more generous than
            // this product already thought that work needed. The request stays at 1Gi, so this
            // is headroom rather than a reservation: five idle workspaces still hold 5Gi
            // between them, and only one actually building takes more.
            '          resources:',
            '            requests:',
            '              cpu: 250m',
            '              memory: 1Gi',
            '            limits:',
            '              cpu: "2"',
            '              memory: 12Gi',
            '          command:',
            '            - /bin/sh',
            '            - -c',
            `            - ${ JSON.stringify(nonroot ? WORKSPACE_SCRIPT_NONROOT : WORKSPACE_SCRIPT) }`,
            '          ports:',
            '            - name: http',
            '              containerPort: ${port}',
            '          env:',
            // Where a package manager keeps what it downloads: one store on the node, for
            // every workspace on it.
            //
            // The init script already exported these before its own `yarn install`, and that is
            // why there IS a shared store - but an export in one shell reaches one shell. An
            // agent typing `yarn install` in a pane, which is most of the installs that happen
            // after the first, inherited nothing and filled `$HOME/.cache/yarn` instead: 6.0 GB
            // of per-workspace caches across seven workspaces, 3.0 GB of it in one created the
            // day before this was written, all of it a second copy of what is already in the
            // store. On the pod they reach every process in it.
            //
            // The store is on the same filesystem as the checkouts, so a cache hit is a local
            // copy rather than a download - which is the spin-up time, not the disk.
            '            - name: YARN_CACHE_FOLDER',
            '              value: /workspaces/.shared/yarn',
            '            - name: npm_config_cache',
            '              value: /workspaces/.shared/npm',
            '            - name: CYPRESS_CACHE_FOLDER',
            '              value: /workspaces/.shared/cypress',
            // Playwright keeps its browsers under the home by default, which the dedupe will
            // not touch (a `.cache` is written in place by too many other things to collapse),
            // so a workspace that runs one test holds its own Chromium, Firefox and WebKit.
            '            - name: PLAYWRIGHT_BROWSERS_PATH',
            '              value: /workspaces/.shared/playwright',
            '            - name: NODE_OPTIONS',
            '              value: --max_old_space_size=4096',
            '            - name: DEV_PROXY_PATH',
            '              value: ""',
            '            - name: NODE_IP',
            '              valueFrom:',
            '                fieldRef:',
            '                  fieldPath: status.hostIP',
            '            - name: API',
            '              value: "${rancherUrl}"',
            // The names the harness's skills read (see workspace-tools.ts): the Rancher, the
            // in-cluster API that answers the harness API's routes, the workspace's own name,
            // and the browser container's CDP, which shares this pod's network.
            '            - name: RANCHER_URL',
            '              value: "${rancherUrl}"',
            '            - name: PROJECT_NAME',
            '              value: ${install}',
            '            - name: HARNESS_PROJECT',
            '              value: ${install}',
            '            - name: HARNESS_API',
            `              value: ${ DEV_API_IN_CLUSTER }`,
            '            - name: CLAUDE_HARNESS_API',
            `              value: ${ DEV_API_IN_CLUSTER }`,
            '            - name: CLAUDE_BROWSER_CDP',
            '              value: http://localhost:9222',
            // The local-cluster address of the shared github-browser. A downstream workspace can't
            // resolve it, but dev-shell sources $WS/.env, which ensureEnvironment writes with the
            // tunnelled localhost value for downstream - so the agent's commands get the right one.
            '            - name: GITHUB_BROWSER_CDP',
            `              value: ${ GITHUB_BROWSER_CDP }`,
            '          envFrom:',
            '            - secretRef:',
            '                name: dev-secrets',
            '                optional: true',
            '          volumeMounts:',
            // The workspaces root, with this one's tree inside it at /workspaces/<name> - the
            // same path the agent pod has it at, so a conversation there and the command it
            // forwards here mean the same thing by a path.
            //
            // The parent rather than this workspace's own directory, for one reason: a hard link
            // cannot cross a mount, even between two mounts of the same filesystem, and the
            // whole saving below is node_modules hard-linked out of a shared template. It does
            // mean a workspace can see its neighbours' trees; they are all the same person's,
            // and the agent pod has had the same view since conversations moved there.
            //
            // Until the uid 1000 template, which mounts its own tree, the caches and the store's
            // objects at the same paths (P1.9b), and has dev-api link node_modules (P1.9a).
            ...(nonroot ? yamlItems(tree.mounts, 12) : ['            - name: work', '              mountPath: /workspaces']),
            '            - name: dev-config',
            '              mountPath: /dev-config',
            '              readOnly: true',
            '            - name: terminal',
            '              mountPath: /seed',
            '              readOnly: true',
            // The same question as the readiness probe below, and it has to be, because a
            // container whose startup probe is failing never has its readiness probe run at
            // all. Fixing readiness alone left the pod unready for ever with the startup probe
            // holding the gate - twenty minutes of "it keeps failing" hid behind that.
            //
            // Twenty minutes of failures allowed (120 x 10s), which is a first boot: yarn
            // install and a cold webpack.
            '          startupProbe:',
            '            exec:',
            '              command:',
            '                - /bin/sh',
            '                - -c',
            '                - test -f /workspaces/${install}/.dev-server.off || bash -c "</dev/tcp/127.0.0.1/${port}"',
            '            periodSeconds: 10',
            '            timeoutSeconds: 5',
            '            failureThreshold: 120',
            // Ready when the dev server answers - or when there is deliberately no dev server.
            //
            // A TCP probe on the port alone made a stopped server mean a pod that is never
            // ready, which is a workspace the page will not draw and an agent cannot be given
            // work in: stopping the server to save two gigabytes broke the workspace instead.
            // The pod is ready when it can be worked in, and a paused dev server does not
            // change that - the tree, the toolchain and the tunnel are all there.
            // Written without a quote in it on purpose: this is a YAML plain scalar inside a
            // template, and every layer that would have to escape a quote is a layer that has
            // got it wrong before. bash's /dev/tcp is the port check; `test -f` is the pause.
            '          readinessProbe:',
            '            exec:',
            '              command:',
            '                - /bin/sh',
            '                - -c',
            '                - test -f /workspaces/${install}/.dev-server.off || bash -c "</dev/tcp/127.0.0.1/${port}"',
            '            periodSeconds: 10',
            '            timeoutSeconds: 5',
            // The harness's browser sidecar, as a second container: Chromium with CDP open on
            // this pod's localhost, opened on the dev server, sharing the workspace's artifacts as
            // /artifacts. Its desktop is what the Browser tab frames.
            //
            // The shared browser's own Chromium, pinned by digest and pulled only when the node does
            // not have it. It was `:latest`, which Kubernetes pulls on every start, so each start
            // downloaded 719 MB again: 28 of the 31 seconds of issue-18062's start on 2026-12-09
            // (designs/workspace-start). The shared browser's digest, so the node keeps one copy for
            // both. Read here rather than at load, where an import cycle through api.ts could find it unset.
            '        - name: browser',
            `          image: ${ GITHUB_BROWSER_IMAGE }`,
            '          imagePullPolicy: IfNotPresent',
            // A desktop and a Chromium: measured at ~400 MB idle, more with tabs open.
            '          resources:',
            '            requests:',
            '              cpu: 100m',
            '              memory: 512Mi',
            '            limits:',
            '              cpu: "1"',
            '              memory: 3Gi',
            '          ports:',
            '            - name: browser',
            '              containerPort: 3000',
            '            - name: cdp',
            '              containerPort: 9222',
            '          env:',
            '            - name: PUID',
            '              value: "1000"',
            '            - name: PGID',
            '              value: "1000"',
            '            - name: CUSTOM_PORT',
            '              value: "3000"',
            '            - name: TITLE',
            '              value: ${install}',
            // --force-renderer-accessibility, because Chromium exports its tree over the ATK
            // bridge only when accessibility is on, and nothing in a container turns it on by
            // itself. It costs nothing when no assistive technology is listening.
            '            - name: CHROME_CLI',
            '              value: "https://localhost:${port} --no-first-run --start-maximized --disable-infobars --allow-insecure-localhost --ignore-certificate-errors --force-dark-mode --force-renderer-accessibility --remote-debugging-port=9222 --remote-allow-origins=*"',
            // The accessibility stack, so a workspace can *show* what a screen reader gets
            // rather than describe it. AT-SPI and speech are installed on every browser (a
            // couple of minutes on first boot, and only once - the image layer is cached);
            // Orca is the tier somebody asks for with `a11y tier orca`, because it is 200MB
            // and needs the desktop switched back to X11.
            '            - name: A11Y_TIER',
            '              value: ${a11yTier}',
            '            - name: DOCKER_MODS',
            '              value: linuxserver/mods:universal-package-install',
            '            - name: INSTALL_PACKAGES',
            '              value: ${a11yPackages}',
            // AT-SPI lives on the D-Bus *session* bus. The X11 desktop starts one itself
            // (`dbus-launch --exit-with-session`, in the image's startwm.sh) and everything it
            // launches - Chromium included - inherits the address, so the tooling can read
            // that address back off the running browser and land on the same bus. Wayland
            // starts no session bus at all, which is why accessibility means X11 here; X is
            // also what xdotool needs for `a11y key` and `a11y type`.
            '            - name: PIXELFLUX_WAYLAND',
            '              value: "false"',
            '          volumeMounts:',
            '            - name: dshm',
            '              mountPath: /dev/shm',
            `            - name: ${ nonroot ? 'tree' : 'work' }`,
            '              mountPath: /artifacts',
            `              subPath: ${ nonroot ? '' : '${install}/' }artifacts`,
            // Written by the seed (layout.mjs) into the workspace's own volume, which is why
            // they are here rather than in a ConfigMap: they are part of the same bundle as
            // the skills and the rules, and they update when those do.
            `            - name: ${ nonroot ? 'tree' : 'work' }`,
            '              mountPath: /opt/a11y',
            `              subPath: ${ nonroot ? '' : '${install}/' }.a11y/opt`,
            '              readOnly: true',
            `            - name: ${ nonroot ? 'tree' : 'work' }`,
            '              mountPath: /custom-cont-init.d',
            `              subPath: ${ nonroot ? '' : '${install}/' }.a11y/init`,
            '              readOnly: true',
            '      volumes:',
            ...(nonroot ? yamlItems([...tree.volumes, TREE_STORE_VOLUME], 8) : [
              '        - name: work',
              '          hostPath:',
              '            path: /var/lib/rancher/dev-workspaces',
              '            type: DirectoryOrCreate',
            ]),
            '        - name: dshm',
            '          emptyDir:',
            '            medium: Memory',
            '            sizeLimit: 1Gi',
            '        - name: dev-config',
            '          configMap:',
            '            name: dev-workspace-config',
            '        - name: terminal',
            '          configMap:',
            '            name: dev-terminal',
            '            defaultMode: 365',
            '            optional: true',
            '',
          ].join('\n'),
        },
        {
          name:    'service.yaml',
          content: [
            'apiVersion: v1',
            'kind: Service',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            labels,
            'spec:',
            // ClusterIP (multi-user P1.10): the page reaches it through this Rancher's service proxy,
            // and a NodePort put the dev server and the desktop on the node's address for anyone.
            '  type: ClusterIP',
            '  selector:',
            '    app: ${namespace}',
            '  ports:',
            '    - name: http',
            '      port: ${port}',
            '      targetPort: http',
            '    - name: browser',
            '      port: 3000',
            '      targetPort: browser',
            '',
          ].join('\n'),
        },
      ],
    },
  };
}

// ── A static build of the dashboard, pointed at a Rancher, on a link anyone can open ────────
//
// The other half of keeping infrastructure apart from tools: a preview is not a dev server
// with a checkout, it is the dashboard built once at a ref and served by nginx, with every API
// path proxied to the Rancher it was built for. The result has an address of its own on the
// node, so a reviewer opens a link and logs in to that Rancher; nothing about the build is
// theirs to set up. Rebuilding is restarting the pod: the init container clones and builds
// into a shared directory and nginx serves what it left there.

/**
 * What the build runs over its index.html, base64 so it travels inside one shell line.
 *
 * Rancher proxies a Service through the apiserver, and the apiserver rewrites every absolute URL
 * in an HTML response to sit under its own proxy path - `/api/v1/namespaces/.../proxy/...` -
 * which Rancher does not serve at that address. The dashboard's index names its scripts with
 * absolute URLs, so through the proxy it named files that could not be fetched. This takes the
 * script and link tags out of the markup and puts them back from a script, which the rewriter
 * never reads; what the app loads after that is its own doing, at the base it was built for.
 *
 * A module script goes back as a module, with its crossorigin: a Vite build's entry is one, and a
 * webpack build's tags come out as before.
 */
export const UNREWRITE_B64 = 'Ly8gUmFuY2hlciBwcm94aWVzIGEgU2VydmljZSB0aHJvdWdoIHRoZSBhcGlzZXJ2ZXIsIGFuZCB0aGUgYXBpc2VydmVyIHJld3JpdGVzIGV2ZXJ5IGFic29sdXRlCi8vIFVSTCBpbiBhbiBIVE1MIHJlc3BvbnNlIHRvIHNpdCB1bmRlciBpdHMgb3duIHByb3h5IHBhdGggLSBhIHBhdGggUmFuY2hlciB0aGVuIGRvZXMgbm90IHNlcnZlLgovLyBTbyB0aGUgYnVpbHQgaW5kZXgncyBzY3JpcHQgYW5kIGxpbmsgdGFncyBhcmUgdGFrZW4gb3V0IG9mIHRoZSBtYXJrdXAgYW5kIHB1dCBiYWNrIGJ5IGEKLy8gc2NyaXB0LCB3aGljaCB0aGUgcmV3cml0ZXIgZG9lcyBub3QgcmVhZC4gRXZlcnl0aGluZyB0aGUgYXBwIGxvYWRzIGFmdGVyIHRoYXQgaXMgSmF2YVNjcmlwdCdzCi8vIGRvaW5nLCBhdCB0aGUgYmFzZSBpdCB3YXMgYnVpbHQgZm9yLgovLwovLyBBIFZpdGUgYnVpbGQncyBlbnRyeSBpcyBhIG1vZHVsZSBzY3JpcHQgYW5kIGl0cyBsaW5rcyBhcmUgbW9kdWxlIHByZWxvYWRzLCB3aXRoIGNyb3Nzb3JpZ2luIG9uCi8vIGVhY2g6IHB1dCBiYWNrIGFzIGEgY2xhc3NpYyBzY3JpcHQsIHRoZSBlbnRyeSBkaWVzIG9uIGl0cyBmaXJzdCBpbXBvcnQuIFNvIGJvdGggZ28gYmFjayBvbiBhcwovLyB0aGV5IHdlcmUuIEEgd2VicGFjayBidWlsZCBoYXMgbmVpdGhlciwgYW5kIGl0cyB0YWdzIGNvbWUgb3V0IGFzIHRoZXkgYWx3YXlzIGRpZC4KY29uc3QgZnMgPSByZXF1aXJlKCdmcycpOwpjb25zdCBmaWxlID0gcHJvY2Vzcy5hcmd2WzJdOwpsZXQgaHRtbCA9IGZzLnJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpOwpjb25zdCB0YWdzID0gW107CmNvbnN0IGNyb3Nzb3JpZ2luID0gKHRhZywgaW50bykgPT4gewogIGNvbnN0IGMgPSAvXHNjcm9zc29yaWdpbig/Oj0iKFteIl0qKSIpPyg/PVtccz5dKS8uZXhlYyh0YWcpOwoKICBpZiAoYykgewogICAgaW50by5jID0gY1sxXSB8fCAnJzsKICB9CgogIHJldHVybiBpbnRvOwp9OwpodG1sID0gaHRtbC5yZXBsYWNlKC88c2NyaXB0XGJbXj5dKlxzc3JjPSIoW14iXSspIltePl0qPjxcL3NjcmlwdD4vZywgKHdob2xlLCBzcmMpID0+IHsKICB0YWdzLnB1c2goY3Jvc3NvcmlnaW4od2hvbGUsIC9cc3R5cGU9Im1vZHVsZSIvLnRlc3Qod2hvbGUpID8geyB0OiAnc2NyaXB0JywgdTogc3JjLCBtOiAxIH0gOiB7IHQ6ICdzY3JpcHQnLCB1OiBzcmMgfSkpOwogIHJldHVybiAnJzsKfSk7Cmh0bWwgPSBodG1sLnJlcGxhY2UoLzxsaW5rXGJbXj5dKlxzaHJlZj0iKFteIl0rKSJbXj5dKj4vZywgKHdob2xlLCBocmVmKSA9PiB7CiAgY29uc3QgcmVsID0gKC9cYnJlbD0iKFteIl0rKSIvLmV4ZWMod2hvbGUpIHx8IFtdKVsxXSB8fCAnc3R5bGVzaGVldCc7CiAgY29uc3QgYXMgPSAoL1xiYXM9IihbXiJdKykiLy5leGVjKHdob2xlKSB8fCBbXSlbMV0gfHwgJyc7CiAgdGFncy5wdXNoKGNyb3Nzb3JpZ2luKHdob2xlLCB7IHQ6ICdsaW5rJywgdTogaHJlZiwgcmVsLCBhcyB9KSk7CiAgcmV0dXJuICcnOwp9KTsKY29uc3QgYm9vdCA9ICc8c2NyaXB0PihmdW5jdGlvbigpe3ZhciB0YWdzPScgKyBKU09OLnN0cmluZ2lmeSh0YWdzKSArICc7dGFncy5mb3JFYWNoKGZ1bmN0aW9uKHgpe3ZhciBlO2lmKHgudD09PSJzY3JpcHQiKXtlPWRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoInNjcmlwdCIpO2Uuc3JjPXgudTtpZih4Lm0pe2UudHlwZT0ibW9kdWxlIjt9ZWxzZXtlLmRlZmVyPXRydWU7fX1lbHNle2U9ZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgibGluayIpO2UuaHJlZj14LnU7ZS5yZWw9eC5yZWw7aWYoeC5hcyl7ZS5hcz14LmFzO319aWYoeC5jIT09dW5kZWZpbmVkKXtlLmNyb3NzT3JpZ2luPXguYzt9ZG9jdW1lbnQuaGVhZC5hcHBlbmRDaGlsZChlKTt9KTt9KSgpOzwvc2NyaXB0Pic7Cmh0bWwgPSBodG1sLnJlcGxhY2UoJzwvaGVhZD4nLCBib290ICsgJzwvaGVhZD4nKTsKZnMud3JpdGVGaWxlU3luYyhmaWxlLCBodG1sKTsKY29uc29sZS5sb2coJ2luZGV4OiAnICsgdGFncy5sZW5ndGggKyAnIHRhZ3MgbW92ZWQgaW50byBhIHNjcmlwdCcpOwo=';

const PREVIEW_BUILD = [
  'set -e',
  'export HOME=/work/.home YARN_CACHE_FOLDER=/work/.yarn-cache NODE_OPTIONS=--max_old_space_size=4096',
  'mkdir -p /work /site/dist /site/nginx',
  // Two sources. A workspace's own build (the Share tab: workspace-tools.ts, buildShare) is a
  // directory on the node that nginx serves as it is, so a rebuild there shows up here with no
  // pod restart; anything else is cloned and built here, once, on the first start.
  // Three sources. A workspace's build fetched from another cluster (the Share tab, hosted on
  // a Rancher of the sidebar's: previews.ts); a workspace's build on this node; a build made
  // here from `ref`.
  'fetch() { rm -rf /work/site.new; mkdir -p /work/site.new; curl -fsSL -H "Authorization: Bearer ${sourceToken}" "${sourceUrl}" | tar -xzf - -C /work/site.new && [ -f /work/site.new/index.html ] && rm -rf /work/site && mv /work/site.new /work/site; }',
  'if [ "${sourceUrl}" != none ]; then',
  '  SITE=/work/site',
  /*
   * Fetched again on every start, so a rebuild in the workspace reaches here with a pod restart.
   *
   * The loop waits on the FETCH, not on a file, and that is the fix for a share that came up
   * serving the build before the one it was deployed for. `shareWorkspace` starts the build and
   * deploys without waiting for it, so the first fetch is usually made while the build is still
   * going - and dev-api now refuses to answer with a build routed for another base (409), which
   * is what the old `until [ -f "$SITE/index.html" ]` could not see: /work is a hostPath and
   * survives a restart, so a stale index.html from a previous deploy satisfied that test on the
   * first pass and the pod stopped asking.
   *
   * Two ceilings, because the two cases want different patience. With a build already here, ten
   * minutes of refusals and then serve what we have - stale is better than a blank page, and the
   * next restart tries again. With nothing here, an hour: there is nothing to serve either way,
   * and a dashboard build on a busy node genuinely takes that long sometimes.
   */
  '  n=0',
  '  while ! fetch; do',
  '    n=$((n + 1))',
  '    if [ -f "$SITE/index.html" ] && [ "$n" -ge 40 ]; then echo "the fetch keeps being refused; serving the build already here"; break; fi',
  '    if [ "$n" -ge 240 ]; then echo "giving up on the fetch"; break; fi',
  '    echo "the workspace build for this base is not fetchable yet; retrying"',
  '    sleep 15',
  '  done',
  'elif [ "${sourceDir}" != none ]; then',
  '  SITE=/workspaces/${sourceDir}',
  '  until [ -f "$SITE/index.html" ]; do echo "waiting for the workspace to build into $SITE"; sleep 10; done',
  'else',
  '  SITE=/site/dist',
  '  [ -d /work/src/.git ] || git clone https://github.com/${repo} /work/src',
  '  cd /work/src',
  '  git fetch --depth 1 origin "${ref}" && git checkout -q FETCH_HEAD',
  '  yarn install --network-timeout 600000',
  // The dashboard is built under /dashboard/ - ROUTER_BASE is where it routes, RESOURCE_BASE
  // where it fetches its assets - with everything else proxied to the Rancher; Storybook is a
  // plain static site.
  '  if [ "${kind}" = storybook ]; then',
  '    yarn build-storybook && rm -rf /site/dist && cp -r storybook/storybook-static /site/dist',
  '  else',
  '    ROUTER_BASE=${base} RESOURCE_BASE=${base} OUTPUT_DIR=/site/dist yarn build',
  // The apiserver rewrites absolute URLs in proxied HTML onto a path Rancher does not serve,
  // so the index loads its scripts from a script instead. See UNREWRITE_B64.
  `    echo ${ UNREWRITE_B64 } | base64 -d > /tmp/unrewrite.js && node /tmp/unrewrite.js /site/dist/index.html`,
  '  fi',
  'fi',
  'if [ "${kind}" = storybook ]; then',
  '  printf "%s\\n" "server {" "  listen ${port};" "  root $SITE;" "  location / { try_files \\$uri \\$uri/ /index.html; }" "}" > /site/nginx/default.conf',
  'else',
  '  printf "%s\\n" "server {" "  listen ${port};" "  client_max_body_size 50m;" "  absolute_redirect off;" "  location = / { return 302 /dashboard/; }" \\',
  // Where an auth provider sends the browser back. The dashboard asks for
  // `<origin>/verify-auth` whatever path it is served at, and its own server redirects that to
  // the `auth/verify` route (shell/server/server-middleware.js); served here by nginx, nothing
  // did, so a GitHub login on a shared link ended on a 404 with the code still in the address bar.
  '    "  location = /verify-auth { return 301 /dashboard/auth/verify\\$is_args\\$args; }" \\',
  '    "  location = /verify-auth-azure { return 301 /dashboard/auth/verify\\$is_args\\$args; }" \\',
  '    "  location /dashboard/ { alias $SITE/; try_files \\$uri \\$uri/ /dashboard/index.html; }" \\',
  '    "  location ~ ^/(js|css|img|fonts|favicon\\\\.png|manifest\\\\.json|robots\\\\.txt)(/|\\$) { root $SITE; }" \\',
  '    "  location / { proxy_pass ${rancherUrl}; proxy_ssl_verify off; proxy_ssl_server_name on; proxy_http_version 1.1;" \\',
  '    "    proxy_set_header Upgrade \\$http_upgrade; proxy_set_header Connection \\"upgrade\\"; proxy_set_header Host \\$proxy_host;" \\',
  // Rancher refuses a websocket whose Origin is not its own host - 403 at the handshake, which
  // is what a browser reports as "WebSocket connection failed" with no reason. Proxied under
  // another name every socket is cross-origin by that rule: terminals, the conversation list,
  // Rancher's own subscribe. The proxy presents the origin it is actually speaking to, which is
  // what it does with Host one line above. Nothing is weakened by it: reaching this proxy at all
  // needs a session cookie for *this* name, which no other site can send.
  '    "    proxy_set_header Origin ${rancherUrl};" \\',
  '    "    proxy_set_header X-Forwarded-Proto https; proxy_read_timeout 3600s; proxy_cookie_domain ~.* \\$host; proxy_cookie_flags ~ nosecure;" \\',
  // Rancher answers with absolute links - `links.self` on every object, built from the Host
  // header it was asked on - and the dashboard follows them. Proxied under another name those
  // links point straight back at the Rancher, so a page served on a public address sends the
  // reviewer's browser to a host only this network can resolve: Chrome asks to "access other
  // devices on your local network" and the dashboard fails with a network error. The upstream
  // is host-routed and answers 404 to any other Host, so the links are rewritten on the way
  // out instead, onto whatever name this preview was opened on. Accept-Encoding is cleared
  // because sub_filter cannot rewrite a gzipped body.
  '    "    proxy_set_header Accept-Encoding \\"\\"; sub_filter_once off; sub_filter_types application/json application/yaml text/plain;" \\',
  '    "    sub_filter \\"${rancherUrl}\\" \\"https://\\$host\\"; }" \\',
  '    "}" > /site/nginx/default.conf',
  'fi',
  'echo built',
].join('\n');

export const PREVIEW_APP = 'dashboard-preview';
export const BROWSER_APP = 'dev-browser';
/** The Apps every Rancher gets; see ensureDefaultApp. */
export const RANCHER_SHARE_APP = 'rancher-share';
/** rancher/dashboard's master in front of a Rancher, one for everybody. See apps-rancher.ts. */
export const RANCHER_MASTER_APP = 'rancher-master';
/** The Apps every Rancher gets; see ensureDefaultApp. */
export const DEFAULT_APPS = [DEFAULT_APP, PREVIEW_APP, BROWSER_APP, RANCHER_SHARE_APP, VPN_APP];

export function dashboardPreviewApp(): Json {
  const labels = [
    `    ${ LABEL_WORKSPACE }: \${install}`,
    `    ${ LABEL_APP }: \${app}`,
    `    ${ LABEL_CLUSTER }: \${hostCluster}`,
  ].join('\n');

  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: PREVIEW_APP },
    spec:       {
      description: 'A static build of the dashboard, or of its Storybook, at a branch, tag or pull request, served by nginx on a link anyone can open. A dashboard build has its API proxied to a Rancher of your choosing.',
      values:      {
        repo:        'rancher/dashboard',
        ref:         'master',
        kind:        'dashboard',
        base:        '/dashboard/',
        // This Rancher's own address, filled in when the App is written (ensureDefaultApp, ownRancherDefaults).
        rancherUrl:  '',
        port:        8080,
        hostCluster: 'local',
        // A build to serve instead of making one: a directory under the node's dev-workspaces
        // (`<workspace>/share/dashboard`, which the Share tab fills). `none` builds from `ref`.
        sourceDir:   'none',
        // Or the same build fetched as a tarball, for a preview on another cluster: the URL
        // (this Rancher's proxy to dev-api) and a token of the person's that it accepts.
        sourceUrl:   'none',
        sourceToken: 'none',
        // The name the cluster's ingress serves it on (`<install>.dev-extension.<node ip>.sslip.io`),
        // or none, which leaves an Ingress nothing answers to.
        host:        'none',
        // The ingress controller of the cluster the share runs on. The Ranchers made in the
        // sidebar run traefik and nothing else, and an Ingress naming a class no controller
        // claims is served by nobody at all.
        ingressClass: 'traefik',
      },
      valueLabels: {
        repo:        'GitHub repository',
        ref:         'Branch, tag, or pull/<n>/head',
        kind:        'dashboard or storybook',
        base:        'Where the dashboard build routes and fetches its assets: /dashboard/, or the path Rancher proxies it at',
        sourceDir:   'A workspace build to serve, as <workspace>/share/<kind> under the node\'s dev-workspaces; none means build from ref',
        sourceUrl:   'A workspace build to fetch as a tarball instead (previews on another cluster); none for neither',
        sourceToken: 'The Rancher API token the fetch is made with',
        host:          'Hostname the cluster\'s ingress serves the preview on; none for no public name',
        ingressClass: 'Ingress class of the cluster the share runs on (traefik on the sidebar\'s Ranchers)',
        rancherUrl:  'Rancher a dashboard build talks to',
        port:        'Port nginx listens on',
        hostCluster: 'Cluster the preview runs on',
      },
      templates: [
        {
          name:    'namespace.yaml',
          content: [
            'apiVersion: v1',
            'kind: Namespace',
            'metadata:',
            '  name: ${namespace}',
            '  labels:',
            labels,
            '  annotations:',
            `    ${ WORKSPACE_PORT_ANNOTATION }: "\${port}"`,
            `    ${ WORKSPACE_SCHEME_ANNOTATION }: http`,
            '    dev.rancher.io/preview: "true"',
            '',
          ].join('\n'),
        },
        {
          name:    'deployment.yaml',
          content: [
            'apiVersion: apps/v1',
            'kind: Deployment',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            '    app: ${namespace}',
            labels,
            'spec:',
            '  replicas: 1',
            '  selector:',
            '    matchLabels:',
            '      app: ${namespace}',
            '  strategy:',
            '    type: Recreate',
            '  template:',
            '    metadata:',
            '      labels:',
            '        app: ${namespace}',
            yamlBlock(labels, 4),
            '    spec:',
            '      initContainers:',
            '        - name: build',
            '          image: node:24',
            '          command:',
            '            - /bin/bash',
            '            - -c',
            `            - ${ JSON.stringify(PREVIEW_BUILD) }`,
            '          volumeMounts:',
            '            - name: work',
            '              mountPath: /work',
            '            - name: site',
            '              mountPath: /site',
            '            - name: workspaces',
            '              mountPath: /workspaces/${sourceDir}',
            '              readOnly: true',
            '      containers:',
            '        - name: workspace',
            '          image: nginx:1.27-alpine',
            '          ports:',
            '            - name: http',
            '              containerPort: ${port}',
            '          volumeMounts:',
            '            - name: site',
            '              mountPath: /site',
            '              readOnly: true',
            '            - name: site',
            '              subPath: nginx',
            '              mountPath: /etc/nginx/conf.d',
            '              readOnly: true',
            '            - name: workspaces',
            '              mountPath: /workspaces/${sourceDir}',
            '              readOnly: true',
            // A fetched build (sourceUrl) is under /work, which nginx has to see as well.
            '            - name: work',
            '              mountPath: /work',
            '              readOnly: true',
            '          readinessProbe:',
            '            tcpSocket:',
            '              port: ${port}',
            '            periodSeconds: 10',
            '      volumes:',
            '        - name: work',
            '          hostPath:',
            '            path: /var/lib/rancher/dev-previews/${install}',
            '            type: DirectoryOrCreate',
            '        - name: site',
            '          emptyDir: {}',
            // The one build it serves, `<workspace>/share/<kind>` (see sourceDir), read-only at the path the
            // build script reads it at, rather than every workspace's tree (multi-user P1.9b): a Directory that
            // must already be there. A preview built from `ref` mounts no tree (render-core.mjs, renderSourceVolume).
            '        - name: workspaces',
            '          ${sourceVolume}',
            '',
          ].join('\n'),
        },
        {
          name:    'service.yaml',
          content: [
            'apiVersion: v1',
            'kind: Service',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            labels,
            'spec:',
            // ClusterIP (multi-user P1.10): reached through the Ingress or this Rancher's service proxy.
            '  type: ClusterIP',
            '  selector:',
            '    app: ${namespace}',
            '  ports:',
            '    - name: http',
            '      port: ${port}',
            '      targetPort: http',
            '',
          ].join('\n'),
        },
        {
          name:    'ingress.yaml',
          content: [
            '# The public name, where the cluster has an ingress controller (the Ranchers made in',
            '# the sidebar run one) and a host was given; elsewhere an Ingress nothing serves.',
            'apiVersion: networking.k8s.io/v1',
            'kind: Ingress',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  annotations:',
            '    nginx.ingress.kubernetes.io/proxy-body-size: "0"',
            '    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"',
            'spec:',
            '  ingressClassName: ${ingressClass}',
            '  rules:',
            '    - host: ${host}',
            '      http:',
            '        paths:',
            '          - path: /',
            '            pathType: Prefix',
            '            backend:',
            '              service:',
            '                name: ${namespace}',
            '                port:',
            '                  number: ${port}',
            '',
          ].join('\n'),
        },
      ],
    },
  };
}

// ── A browser to look at things in, separate from anything it looks at ──────────────────────
//
// The same Chromium Extension Studio keeps, as an App: its DevTools port for an agent or a
// test to drive, its web UI for a person to watch. One per cluster is the usual number, which
// is why it is an App rather than part of every workspace.

export function devBrowserApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: BROWSER_APP },
    spec:       {
      description: 'A Chromium with its DevTools protocol open, for agents and tests to drive and for people to watch. Shared by every workspace that points at it.',
      values:      {
        image:       'lscr.io/linuxserver/chromium:latest',
        // This Rancher's own address, filled in when the App is written (ensureDefaultApp, ownRancherDefaults).
        startUrl:    '',
        hostCluster: 'local',
      },
      valueLabels: {
        image:       'Chromium image',
        startUrl:    'Page it opens on',
        hostCluster: 'Cluster the browser runs on',
      },
      templates: [
        {
          name:    'namespace.yaml',
          content: [
            'apiVersion: v1',
            'kind: Namespace',
            'metadata:',
            '  name: ${namespace}',
            '  labels:',
            `    ${ LABEL_WORKSPACE }: \${install}`,
            `    ${ LABEL_APP }: \${app}`,
            `    ${ LABEL_CLUSTER }: \${hostCluster}`,
            '  annotations:',
            `    ${ WORKSPACE_PORT_ANNOTATION }: "3000"`,
            `    ${ WORKSPACE_SCHEME_ANNOTATION }: http`,
            '',
          ].join('\n'),
        },
        {
          name:    'deployment.yaml',
          content: [
            'apiVersion: apps/v1',
            'kind: Deployment',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            '    app: ${namespace}',
            `    ${ LABEL_WORKSPACE }: \${install}`,
            'spec:',
            '  replicas: 1',
            '  selector:',
            '    matchLabels:',
            '      app: ${namespace}',
            '  template:',
            '    metadata:',
            '      labels:',
            '        app: ${namespace}',
            `        ${ LABEL_WORKSPACE }: \${install}`,
            '    spec:',
            '      containers:',
            '        - name: workspace',
            '          image: ${image}',
            '          ports:',
            '            - name: http',
            '              containerPort: 3000',
            '            - name: cdp',
            '              containerPort: 9222',
            '          env:',
            '            - name: PUID',
            '              value: "1000"',
            '            - name: PGID',
            '              value: "1000"',
            '            - name: CUSTOM_PORT',
            '              value: "3000"',
            '            - name: TITLE',
            '              value: Dev browser',
            '            - name: CHROME_CLI',
            '              value: "${startUrl} --no-first-run --start-maximized --disable-infobars --ignore-certificate-errors --remote-debugging-port=9222 --remote-allow-origins=*"',
            '          volumeMounts:',
            '            - name: dshm',
            '              mountPath: /dev/shm',
            '      volumes:',
            '        - name: dshm',
            '          emptyDir:',
            '            medium: Memory',
            '            sizeLimit: 1Gi',
            '',
          ].join('\n'),
        },
        {
          name:    'service.yaml',
          content: [
            'apiVersion: v1',
            'kind: Service',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            'spec:',
            '  type: NodePort',
            '  selector:',
            '    app: ${namespace}',
            '  ports:',
            '    - name: http',
            '      port: 3000',
            '      targetPort: http',
            '    - name: cdp',
            '      port: 9222',
            '      targetPort: cdp',
            '',
          ].join('\n'),
        },
      ],
    },
  };
}

/** Create the built-in Apps that are missing. Quiet: this runs for everyone on every load. */
export async function ensureDefaultApp(store: Store, { fresh = false }: { fresh?: boolean } = {}): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  // The release pin (release-pin.mjs): one naming another release leaves the Apps, and the types they are in, alone.
  if (await installPinned('appsplus.io Apps (the workspace and tool templates)')) {
    return;
  }
  /*
   * A setup the administrator just consented to (P2): the Apps through the API Kubernetes serves for the CRDs,
   * which needs no schema of Steve's. On P2's fresh Rancher 2.15 Steve had not learned the new types within the wait
   * below, and after a removal and a reinstall the page's store still held the deleted types' schemas, so both times
   * setup ended with no templates and nothing said so. A cluster that already has Dev takes the path below as before.
   */
  if (fresh) {
    await ensureAppsPlusCrds().catch(() => false);
    const native = `${ clusterBase('local') }/apis/appsplus.io/v1alpha1/apps`;
    let have: Json = null;

    for (let attempt = 0; attempt < 30 && !have; attempt++) {
      have = await devFetch(native, { timeoutMs: 10_000 }).catch(() => null);
      if (!have) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    if (!have) {
      return;
    }
    const names = new Set((have.items || []).map((app: Json) => app?.metadata?.name));
    const own = await ownServerUrl(store);

    for (const body of [rancherWorkspaceApp(), dashboardPreviewApp(), devBrowserApp(), rancherSingleApp(), rancherShareApp(), rancherMasterApp(), labVpnApp(), ...lteApps()].map((app) => ownRancherDefaults(app, own))) {
      if (names.has(body.metadata.name)) {
        continue;
      }
      const fingerprint = definitionVersion(body.spec);

      body.metadata.annotations = {
        ...(body.metadata.annotations || {}),
        [DEFINITION_ANNOTATION]:    LEGACY_FINGERPRINTS[body.metadata.name] || fingerprint,
        [DEFINITION_ANNOTATION_V2]: LEGACY_FINGERPRINTS_V2[body.metadata.name] || fingerprint,
        [DEFINITION_ANNOTATION_V3]: LEGACY_FINGERPRINTS_V3[body.metadata.name] || fingerprint,
        [DEFINITION_ANNOTATION_V4]: LEGACY_FINGERPRINTS_V4[body.metadata.name] || fingerprint,
        [DEFINITION_STAMP]:         `${ extensionVersion() }|${ fingerprint }`,
      };
      await devFetch(native, { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined);
    }

    return;
  }

  // The types first, then the Apps in them: installing this extension has to be enough (see
  // apps-plus.ts). A Rancher that already has them does one read and moves on.
  if (!appsPlusAvailable(store)) {
    await ensureAppsPlusCrds().catch(() => false);

    /*
     * Wait for Steve to learn the type, rather than leaving it to the next page load.
     *
     * It used to return here: the CRDs were made and the Apps that go in them were left for
     * whenever somebody reloaded. On a Rancher that has just had this extension installed that
     * is the whole of the first experience - open the product, go to make a workspace, and there
     * are no templates to make one from, with nothing saying why or that reloading would fix it.
     *
     * Steve picks a new type up on its next schema refresh, which is seconds away, so this asks
     * it to refresh and then watches for the schema to appear. Bounded, and it gives up quietly:
     * failing to wait leaves exactly the behaviour that was here before.
     */
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await store.dispatch('management/loadSchemas', true).catch(() => undefined);

      if (appsPlusAvailable(store)) {
        break;
      }
    }

    if (!appsPlusAvailable(store)) {
      return;
    }
  }

  const apps = await store.dispatch('management/findAll', { type: APP }).catch(() => null);

  if (!apps) {
    return;
  }

  const byName = new Map(apps.map((app: Json) => [app.metadata?.name, app]));
  const own = await ownServerUrl(store);

  for (const body of [rancherWorkspaceApp(), dashboardPreviewApp(), devBrowserApp(), rancherSingleApp(), rancherShareApp(), rancherMasterApp(), labVpnApp(), ...lteApps()].map((app) => ownRancherDefaults(app, own))) {
    // The definition's fingerprint rides on the App, so a definition that changed in this bundle
    // reaches a cluster that already has the App - the templates lesson: an App seeded once and
    // never touched again strands every workspace made after the definition moved on. Existing
    // Installations keep what they rendered; new ones get the new templates.
    const fingerprint = definitionVersion(body.spec);
    const existing: Json = byName.get(body.metadata.name);
    // Two dashboards on different versions of this extension must not take turns rewriting the
    // App - Apps Plus re-renders every Installation each time, replacing running workspace
    // pods mid-conversation. Versions up to 0.3.2 compare the older annotation with their own
    // fingerprint and rewrite on a mismatch, so it is left holding the value they expect
    // (LEGACY_FINGERPRINTS) and this version keeps its own in an annotation of its own.
    const annotations = {
      ...(body.metadata.annotations || {}),
      [DEFINITION_ANNOTATION]:    LEGACY_FINGERPRINTS[body.metadata.name] || fingerprint,
      [DEFINITION_ANNOTATION_V2]: LEGACY_FINGERPRINTS_V2[body.metadata.name] || fingerprint,
      [DEFINITION_ANNOTATION_V3]: LEGACY_FINGERPRINTS_V3[body.metadata.name] || fingerprint,
      [DEFINITION_ANNOTATION_V4]: LEGACY_FINGERPRINTS_V4[body.metadata.name] || fingerprint,
      [DEFINITION_STAMP]:         `${ extensionVersion() }|${ fingerprint }`,
    };

    body.metadata.annotations = annotations;

    if (!existing) {
      const app = await store.dispatch('management/create', { type: APP, ...body });

      await app.save().catch(() => {});
    } else if (shouldRewrite(existing.metadata?.annotations?.[DEFINITION_STAMP], fingerprint, pinnedHere())) {
      existing.spec = body.spec;
      existing.metadata.annotations = { ...(existing.metadata.annotations || {}), ...annotations };
      await existing.save().catch(() => {});
    }
  }
}

/**
 * The App with the values that name this Rancher's own address (`rancherUrl`, `startUrl`) filled in where the
 * definition leaves them empty. Filled before the fingerprint is taken, so a cluster whose address is the one an
 * earlier release wrote in finds its Apps unchanged and renders nothing again.
 */
export function ownRancherDefaults(app: Json, own: string): Json {
  const values = app?.spec?.values;

  if (!own || !values) {
    return app;
  }
  for (const key of ['rancherUrl', 'startUrl']) {
    if (values[key] === '') {
      values[key] = own;
    }
  }

  return app;
}

/** This Rancher's `server-url`, else the page's origin: the address it gives out for itself. */
async function ownServerUrl(store: Store): Promise<string> {
  const setting: Json = await Promise.resolve().then(() => store.dispatch('management/find', { type: 'management.cattle.io.setting', id: 'server-url' })).catch(() => null);

  return String(setting?.value || setting?.default || '').replace(/\/$/, '') || globalThis.window?.location?.origin || '';
}

/** Where an App carries the fingerprint of the definition that wrote it. */
export const DEFINITION_ANNOTATION_V2 = 'dev.rancher.io/definition-v2';
/** The annotation versions up to 0.3.2 read; see ensureDefaultApp for why it is kept. */
export const DEFINITION_ANNOTATION = 'dev.rancher.io/definition';
/** What a 0.3.2 dashboard computes for the Apps it knows, so it finds them as it left them. */
const LEGACY_FINGERPRINTS: Record<string, string> = { [DEFAULT_APP]: '50f2859d', [BROWSER_APP]: 'fff28dbc' };
/** Where this version keeps its fingerprint; 0.3.3 to 0.3.10 read the -v2 one the same way 0.3.2 read the first. */
export const DEFINITION_ANNOTATION_V3 = 'dev.rancher.io/definition-v3';
/** What a 0.3.10 dashboard computes for the Apps it knows, kept in -v2 so it leaves them be. */
const LEGACY_FINGERPRINTS_V2: Record<string, string> = {
  'rancher-dev': 'aac0f653', 'dashboard-preview': 'ee04e302', 'dev-browser': 'fff28dbc',
};
/** Where this version keeps its fingerprint; 0.3.11 to 0.3.15 read -v3. */
export const DEFINITION_ANNOTATION_V4 = 'dev.rancher.io/definition-v4';
/** What a 0.3.15 dashboard computes, kept in -v3 so it leaves the Apps be. */
const LEGACY_FINGERPRINTS_V3: Record<string, string> = {
  'rancher-dev': '997b8aae', 'dashboard-preview': 'ee04e302', 'dev-browser': 'fff28dbc',
};
/** What a 0.3.19 dashboard computes, kept in -v4 so it leaves the Apps be. The last of these. */
const LEGACY_FINGERPRINTS_V4: Record<string, string> = {
  'rancher-dev': '997b8aae', 'dashboard-preview': '15f54d51', 'dev-browser': 'fff28dbc',
};

/**
 * Where the fingerprint lives from 0.3.20 on, and the end of the pacifier ladder above.
 *
 * Four versions of this extension have each added an annotation of their own, because an older
 * tab that finds a fingerprint it did not write rewrites the App back to the definition it
 * knows, and two tabs then take turns replacing every workspace's pods. What stops that for
 * good is saying *who* wrote it: this annotation carries the extension's version beside the
 * fingerprint, and a dashboard older than the one that wrote it leaves the App alone. An
 * older tab is then wrong about the App for as long as it stays open, which is what it should
 * be - it is the one that is behind.
 */
export const DEFINITION_STAMP = RENDER_DEFINITION_STAMP;

function extensionVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
    return String(require('./package.json').version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

/** `a` is older than `b`, by the numbers in them. */
function olderThan(a: string, b: string): boolean {
  const left = a.split('.').map((part) => parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => parseInt(part, 10) || 0);

  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) < (right[i] || 0);
    }
  }

  return false;
}

/**
 * Rewrite when the definition moved on, unless a newer dashboard wrote what is there; or whoever wrote it, when the
 * release pin names this release (`pinned`, live dev's Phase 5c), since that is a rollback to this release's Apps.
 */
function shouldRewrite(stamp: string | undefined, fingerprint: string, pinned = false): boolean {
  const [wroteVersion = '0.0.0', wroteFingerprint = ''] = String(stamp || '').split('|');

  if (wroteFingerprint === fingerprint) {
    return false;
  }

  return pinned || !olderThan(extensionVersion(), wroteVersion);
}

function definitionVersion(spec: Json): string {
  const text = JSON.stringify(spec);
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return (h >>> 0).toString(16);
}
