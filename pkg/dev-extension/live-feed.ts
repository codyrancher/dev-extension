/**
 * The live slot from the product's side (docs/live-dev/plan.md §6.2, §6.4, §6.5 and Phase 3): what a page does
 * with dev-api's `/live` record, pushed on its hub. live-feed.mjs has the rules as plain functions; this wires them.
 *
 * - **The live UIPlugin is a person's to create** (decision A). The owner's Start (startLiveSlot) asks dev-api for
 *   the tool through ui-aggregator-api, and this tab then creates UIPlugin `dev-extension-live` as the person,
 *   through Steve, as the page's installers write: once the tool serves its first build, since before that every
 *   tab would load a 503. The same rule runs in every admin's stable tab, so a slot started with no tab open (or
 *   whose starting tab closed before the first build) waits for the next admin page, which creates it. dev-api
 *   only patches it and deletes it.
 * - **A live tab hears about new builds** and hands the pill the news (tellPill): "#45 ready · reload". Nothing
 *   reloads by itself (decision 6).
 * - **A visible live tab keeps the slot's lease**, through the tools' own renew route.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare, never kept as a
 * property of something else.
 */
import { isAdminUser } from '@shell/store/type-map';
import { CHANNEL } from './channel';
import { tellPill, whenManagementReady } from './channel';
import { watch } from './events';
import { clusterBase, devFetch, createWorkspace, workspaceNameError } from './api';
import { renewTool, startTool, stopTool } from './tools';
import type { Tool } from './tools';
import { dashboardStore } from './dashboard-app';
import { DEFAULT_LEASE_MINUTES } from './config/constants';
import { LIVE_TOOL_KIND } from './live-tool.mjs';
import { livePluginBody, livePluginWanted } from './live-plugin.mjs';
import { releaseHandOff } from './release-install';
import { liveExperimentRequest } from './live-menu.mjs';
import {
  liveNewsOf, liveRenewDue, LIVE_FEED_EVERY_MS, LIVE_RENEW_CHECK_MS, LIVE_RENEW_MINUTES,
} from './live-feed.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** What the slot last said, as this page heard it. */
let last: Json = null;
/** When this tab last renewed the slot's lease. */
let renewedAt = 0;
let renewTimer: ReturnType<typeof setTimeout> | null = null;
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
    last = record;
    ensureLivePlugin(record).catch(() => undefined);
    releaseHandOff(record?.release);
  }, { every: LIVE_FEED_EVERY_MS });
}

/**
 * The owner's Start, the one there is: the workspace's Tools strip and the Dev menu's Live section both call this
 * (the Live tab is Phase 4). The tool through ui-aggregator-api, as every page write to dev-api goes, which dev-api
 * accepts only from a person (decision 3); then this tab follows the slot and creates the UIPlugin when its first
 * build is served, once however many places pressed Start (followSlot keeps one watch, ensureLivePlugin one ask per
 * binding).
 */
export async function startLiveSlot(workspace: string): Promise<Tool> {
  const tool = await startTool(workspace, LIVE_TOOL_KIND, DEFAULT_LEASE_MINUTES);

  followSlot();

  return tool;
}

/** The owner's Stop, from the Tools strip or the Dev menu: the tool goes, and dev-api deletes the live UIPlugin with it. */
export function stopLiveSlot(workspace: string): Promise<void> {
  return stopTool(workspace, LIVE_TOOL_KIND);
}

/**
 * The Dev menu's New experiment: a leased workspace of this extension's repository, made the way the Create Workspace
 * dialog makes one (api.ts's createWorkspace, which is dev-api's POST /workspaces), then the slot started on it by
 * the one Start above. The tool waits for the new checkout's dependencies before its first build, so the section
 * says "waiting" meanwhile. Answers the name dev-api made it under.
 */
export async function newLiveExperiment(store: Json, typed: string): Promise<string> {
  const request = liveExperimentRequest(typed);
  const why = workspaceNameError(request.name);

  if (why) {
    throw new Error(why);
  }
  const made = await createWorkspace(store, request.name, request.app, 'local', { repo: request.repo });

  await startLiveSlot(made);

  return made;
}

function visible(): boolean {
  return document.visibilityState !== 'hidden';
}

/** Renew the slot's lease if this tab is a visible live tab and the lease is running down (liveRenewDue). */
function maybeRenew(): void {
  const workspace = liveRenewDue({
    live: (window as Json).__devChannel?.active === 'live', visible: visible(), record: last, now: Date.now(), lastAt: renewedAt,
  });

  if (!workspace) {
    return;
  }
  renewedAt = Date.now();
  renewTool(workspace, LIVE_TOOL_KIND, LIVE_RENEW_MINUTES).catch((e: Json) => {
    console.warn(`[dev] the live slot's lease could not be renewed: ${ e?.message || e }`); // eslint-disable-line no-console
  });
}

/** The lease's beat while the tab is visible, and none while it is hidden. */
function beat(): void {
  if (renewTimer !== null) {
    clearTimeout(renewTimer);
    renewTimer = null;
  }
  if (!visible()) {
    return;
  }
  renewTimer = setTimeout(() => {
    renewTimer = null;
    maybeRenew();
    beat();
  }, LIVE_RENEW_CHECK_MS);
}

/** A live tab: the news for the pill, and the lease. */
function followAsLiveTab(): void {
  watch('/live', (record: Json) => {
    last = record;
    tellPill(liveNewsOf(record));
    maybeRenew();
  }, { every: LIVE_FEED_EVERY_MS });
  document.addEventListener('visibilitychange', () => {
    maybeRenew();
    beat();
  });
  beat();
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
 * Started once the person is signed in (main.ts). In a live build this tab is a live tab: the live bundle starts
 * its product only there. In the stable build, only an admin's tab follows the slot.
 */
export function startLiveFeed(): void {
  if (started) {
    return;
  }
  started = true;
  if (CHANNEL === 'live') {
    followAsLiveTab();

    return;
  }
  whenAdmin(followSlot);
}
