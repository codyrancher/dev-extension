/**
 * The live build from the product's side (docs/live-dev/plan.md §6.2 and "Always on"): what a page does with
 * dev-api's `/live` record, pushed on its hub. live-feed.mjs has the rules as plain functions; this wires them.
 *
 * - **The live UIPlugin is a person's to create** (decision A). dev-api keeps the live build running on `lte-live`
 *   whatever any page does, and the first admin's stable tab to see it serving creates UIPlugin `dev-extension-live`
 *   as the person, through Steve, as the page's installers write: once the tool serves its first build, since before
 *   that every tab would load a 503. dev-api only patches it and deletes it.
 * - Nothing here starts, stops or renews the build any more (the owner's word, 2026-11-16: it is always on), and a
 *   live tab is told nothing: its badge says "Live" and no more, and a newer build being ready is the Dev menu's.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare, never kept as a
 * property of something else.
 */
import { isAdminUser } from '@shell/store/type-map';
import { CHANNEL, whenManagementReady } from './channel';
import { watch } from './events';
import { clusterBase, devFetch } from './api';
import { dashboardStore } from './dashboard-app';
import { livePluginBody, livePluginWanted } from './live-plugin.mjs';
import { releaseHandOff } from './release-install';
import { LIVE_FEED_EVERY_MS } from './live-feed.mjs';

type Json = any;

/** The stable tab's watch of /live, once it has one. */
let following: (() => void) | null = null;
let started = false;
/** The tool namespaces this tab has created the UIPlugin for: one ask per binding, whatever the answer. */
const asked = new Set<string>();

/**
 * Create the live UIPlugin, as the person, through Steve: `install` in step C4's table of the page's writes, so
 * a live build never makes it (its installers are silent: the build is a branch's, and must not write what the
 * stable release owns). 409 is an answer too: another tab got there first.
 */
async function createLivePlugin(namespace: string): Promise<string> {
  if (CHANNEL === 'live') {
    return 'skipped';
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const annotations = require('./package.json')?.rancher?.annotations || {};

  try {
    await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.uiplugins`, { method: 'POST', body: JSON.stringify(livePluginBody({ namespace, annotations })) });

    return 'created';
  } catch (e) {
    const failed = e as Json;

    if (Number(failed?.status) === 409) {
      return 'present';
    }
    console.warn(`[dev] the live UIPlugin for ${ namespace } could not be created: ${ failed?.message || failed }`); // eslint-disable-line no-console

    return `refused: ${ failed?.message || failed }`;
  }
}

/** The UIPlugin, if the slot's record says it is wanted now and this tab has not asked for this binding yet. */
export async function ensureLivePlugin(record: Json): Promise<string> {
  if (!livePluginWanted(record)) {
    return 'not wanted';
  }
  const namespace = String(record.tool.namespace);

  if (asked.has(namespace)) {
    return 'asked already';
  }
  asked.add(namespace);

  return createLivePlugin(namespace);
}

/**
 * A stable tab's watch of the slot: the UIPlugin, once the first build is served and none is there; and (Phase 5c) the
 * release runner's record, which an admin's tab installs as the person when it is ready (release-install.ts).
 */
function followSlot(): void {
  if (following) {
    return;
  }
  following = watch('/live', (record: Json) => {
    ensureLivePlugin(record).catch(() => undefined);
    releaseHandOff(record?.release);
  }, { every: LIVE_FEED_EVERY_MS });
}

/** Whether the shell says this person is a Rancher admin; no while its schemas have not arrived. */
function admin(getters: Json): boolean {
  try {
    return !!isAdminUser(getters);
  } catch (e) {
    return false;
  }
}

/**
 * Run `then` if the shell says this person is a Rancher admin (decision 5), asked once its management store has
 * loaded. Watched on the shell's `managementReady` (channel.ts's whenManagementReady), not on isAdminUser: that
 * reads the schemas through a function-valued getter, which throws until they load and whose reactivity is the
 * shell's schema cache's, not something to watch.
 */
function whenAdmin(then: () => void): void {
  const store = dashboardStore();

  if (!store) {
    return;
  }
  whenManagementReady(store, () => {
    if (admin(store.getters)) {
      then();
    }
  });
}

/**
 * Started once the person is signed in (main.ts). Only an admin's stable tab follows the build, for the UIPlugin; a
 * live build never writes what the stable release owns (step C4's table), so a live tab does nothing here.
 */
export function startLiveFeed(): void {
  if (started || CHANNEL === 'live') {
    return;
  }
  started = true;
  whenAdmin(followSlot);
}
