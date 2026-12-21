/**
 * Live Hooks bootstrap, live watcher, and runtime integration (`LH2.5`).
 *
 * Stays lightweight in the main bundle (`R-1`): `@vue/compiler-dom` and `hooks/runtime.ts`
 * are ONLY dynamically imported when hooks are on AND at least one enabled hook exists.
 */
import * as VueRuntime from 'vue';
import { reactive } from 'vue';
import {
  listMyHooks,
  getMyHook,
  putMyHook,
  reportMyHookStatus,
  setMyHookEnabled,
  restoreMyHookVersion,
  openMyHooksWorkspace,
  setClusterHooksEnabled,
  deleteMyHook,
  devFetch,
  OUR_VERSION,
} from '../api';
import { devApi as devApiHttp } from '../http';
import {
  allTools, workspaceTools, startTool, renewTool, stopTool,
} from '../tools';
import { watch as watchApi } from '../events';
import { settingsSource } from '../settings-source';
import { openAgentPanel } from '../overlay';
import { createHookApi, STOCK_ROUTES } from './api-adapter';
import { registerNavHook } from './nav-surface.mjs';
import {
  clearHookPages,
  normalizeHookPath,
  registerHookPage,
  resolveHookPage,
} from './page-lookup.mjs';
import {
  readHooksTabState,
  setHooksTabState,
} from './tab-state.mjs';
import { hookUpdateToastMessage } from './ui-state.mjs';
import type { HookRecord } from './runtime';
import type { WorkbenchHookApi } from './surface';

export interface CompiledChatHookEntry {
  id:                string;
  sigil:             string;
  title:             string;
  version:           number;
  renderKey:         number;
  sourceHash:        string;
  component:         Record<string, unknown>;
  rawComponent:      Record<string, unknown>;
  api:               WorkbenchHookApi;
  supportsStreaming: boolean;
}

export interface CompiledWidgetHookEntry {
  id:           string;
  title:        string;
  version:      number;
  renderKey:    number;
  sourceHash:   string;
  component:    Record<string, unknown>;
  rawComponent: Record<string, unknown>;
  api:          WorkbenchHookApi;
}

const BOOTING_KEY = 'dev.hooks.booting';
const ORIGINAL_PREFIX = 'dev.hooks.original.';
const INPUT_IDLE_MS = 2000;

export interface HookRuntimeStatus {
  state:               'ok' | 'failed' | 'runtime-error' | 'off';
  version:             number;
  showingVersion?:     number;
  error?:              string;
  runtimeError?:       string;
  apiVersionMismatch?: boolean;
  requiredApiVersion?: number;
  reason?:             string;
  missingModule?:      string;
  workbenchVersion?:   string;
  dismissed?:          boolean;
  seenFailure?:        boolean;
}

export interface HookAdminNotice {
  id:         string;
  action:     'disable-one' | 'enable-one' | 'disable-all' | 'enable-all' | 'stop-tool' | string;
  hookId?:    string;
  hookTitle?: string;
  toolKind?:  string;
  toolLabel?: string;
  workspace?: string;
  by:         string;
  reason:     string;
  at:         string;
}

export interface HooksStoreState {
  ready:          boolean;
  loading:        boolean;
  loadError:      string;
  switching:      boolean;
  tabState:       'on' | 'off';
  tabSource:      string;
  clusterEnabled: boolean;
  adminOffBy:     string;
  adminOffReason: string;
  adminOffAt:     string;
  adminNotices:   HookAdminNotice[];
  cannotRun:      '' | 'csp' | 'no-compiler';
  seenHung:       boolean;
  hooks:          HookRecord[];
  statuses:       Record<string, HookRuntimeStatus>;
  originalPaths:  Record<string, boolean>;
  versionBump:    number;
  toast:          { id: number; message: string } | null;
  lastOwner:      string;
}

export const hooksState: HooksStoreState = reactive({
  ready:          false,
  loading:        false,
  loadError:      '',
  switching:      false,
  tabState:       readHooksTabState(),
  tabSource:      typeof window !== 'undefined' ? String((window as unknown as { __devHooks?: { source?: string } }).__devHooks?.source || 'default') : 'default',
  clusterEnabled: true,
  adminOffBy:     '',
  adminOffReason: '',
  adminOffAt:     '',
  adminNotices:   [],
  cannotRun:      '',
  seenHung:       false,
  hooks:          [],
  statuses:       {},
  originalPaths:  {},
  versionBump:    0,
  toast:          null,
  lastOwner:      '',
});

const STOCK_PATH_SET = new Set(Object.values(STOCK_ROUTES).map((r) => normalizeHookPath(r.path)));

let runtimePromise: Promise<typeof import('./runtime')> | null = null;
let loadedRuntime: typeof import('./runtime') | null = null;
let lastInteractionAt = 0;
let deferTimer: ReturnType<typeof setTimeout> | null = null;
let pendingRecords: HookRecord[] | null = null;
let toastSeq = 0;
let appliedVersions = new Map<string, number>();
const chatHooksBySigil = new Map<string, CompiledChatHookEntry>();
const lastWorkingChatHooks = new Map<string, CompiledChatHookEntry>();
const chatHookRenderKeys = new Map<string, { sig: string; key: number }>();
const widgetHooksById = new Map<string, CompiledWidgetHookEntry>();
const lastWorkingWidgetHooks = new Map<string, CompiledWidgetHookEntry>();
const widgetHookRenderKeys = new Map<string, { sig: string; key: number }>();
/**
 * Each page hook's compiled component and what it was compiled from. A snapshot that changes neither keeps the same
 * component, so DevShell patches the page rather than mounting it again: a page that throws in setup is mounted once
 * per version, not once per push of /me/hooks.
 */
const compiledPages = new Map<string, { sig: string; compiled: { component: Record<string, unknown>; scopedCss: string; unstable: boolean } }>();
/**
 * What this tab last told dev-api of each hook. Every status POST makes dev-api publish /me/hooks, which every open tab
 * applies, so telling it the same failure again was a loop (10031: about 1,680 POSTs in 25 s on a failing page).
 */
const reportedStatus = new Map<string, string>();
/**
 * The version of each hook whose failure the person has seen. A failure is its hook's version, not its words: one
 * version can fail many ways (10033: a setup that throws, then a template that uses what setup would have returned),
 * and only a new version is news.
 */
const seenFailures = new Map<string, number>();
/**
 * The newest write of each hook this tab has applied: its version, and when dev-api saved it. A snapshot can come after
 * a newer one (a poll begun before a save and answered after its push), and drawing it put the old version back for a
 * moment: 10033 mounted v4, then v3, then v4 again.
 */
const appliedWrites = new Map<string, { version: number; at: number }>();
/** Snapshots begun, and the last of them drawn: one that finishes after a later one was drawn is not drawn. */
let snapshotsBegun = 0;
let snapshotDrawn = 0;

/** Lazily load the `@vue/compiler-dom` runtime chunk (`R-1`). */
function loadRuntimeChunk(): Promise<typeof import('./runtime')> {
  if (!runtimePromise) {
    runtimePromise = import(/* webpackChunkName: "hooks-runtime" */ './runtime').then((mod) => {
      loadedRuntime = mod;

      return mod;
    });
  }

  return runtimePromise;
}

function readSession(key: string): string {
  try {
    return typeof window !== 'undefined' && window.sessionStorage
      ? (window.sessionStorage.getItem(key) || '')
      : '';
  } catch {
    return '';
  }
}

function writeSession(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (value) {
        window.sessionStorage.setItem(key, value);
      } else {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage quota or privacy-mode refusals.
  }
}

/** Whether a hook path replaces one of Workbench's stock pages. */
export function isReplacingStockPath(routePath: string): boolean {
  const norm = normalizeHookPath(routePath);

  if (!norm) {
    return false;
  }
  if (STOCK_PATH_SET.has(norm)) {
    return true;
  }
  const parts = norm.split('/');

  for (const stock of STOCK_PATH_SET) {
    const sp = stock.split('/');

    if (sp.length !== parts.length) {
      continue;
    }
    if (sp.every((seg, i) => seg.startsWith(':') || seg === parts[i])) {
      return true;
    }
  }

  return false;
}

/** Whether the person chose "Show the original page" for `routePath` in this tab (`P-9`). */
export function isOriginalPageShown(routePath: string): boolean {
  const norm = normalizeHookPath(routePath);

  if (!norm) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(hooksState.originalPaths, norm)) {
    return Boolean(hooksState.originalPaths[norm]);
  }

  return readSession(`${ ORIGINAL_PREFIX }${ norm }`) === '1';
}

/** Toggle per-tab "Show the original page" (`P-9`, zero dev-api writes). */
export function setOriginalPageShown(routePath: string, showOriginal: boolean): void {
  const norm = normalizeHookPath(routePath);

  if (!norm) {
    return;
  }
  hooksState.originalPaths[norm] = Boolean(showOriginal);
  writeSession(`${ ORIGINAL_PREFIX }${ norm }`, showOriginal ? '1' : '');
  hooksState.versionBump++;
}

/** Check whether the user is actively typing or just interacted with the page (`W-9`). */
export function isInputBusy(now = Date.now()): boolean {
  if (lastInteractionAt && now - lastInteractionAt < INPUT_IDLE_MS) {
    return true;
  }
  if (typeof document === 'undefined') {
    return false;
  }
  const active = document.activeElement as HTMLElement | null;

  if (active) {
    const tag = String(active.tagName || '').toUpperCase();

    if (tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable) {
      return true;
    }
  }
  try {
    const fields = document.querySelectorAll('textarea, input[type="text"], input:not([type])');

    for (const el of fields) {
      const val = String((el as HTMLInputElement).value || '').trim();

      if (val && el === document.activeElement) {
        return true;
      }
    }
  } catch {
    // Ignore selector issues in non-DOM test environments.
  }

  return false;
}

/** Record user key/pointer activity for `W-9` redraw deferral. */
export function noteHookUserActivity(now = Date.now()): void {
  lastInteractionAt = now;
}

/** Clear all active hook registrations and in-memory state (`S-5` on sign-out / owner switch). */
export function clearHooksCache(): void {
  registerNavHook(null);
  clearHookPages();
  chatHooksBySigil.clear();
  lastWorkingChatHooks.clear();
  chatHookRenderKeys.clear();
  widgetHooksById.clear();
  lastWorkingWidgetHooks.clear();
  widgetHookRenderKeys.clear();
  hooksState.hooks = [];
  hooksState.statuses = {};
  hooksState.originalPaths = {};
  hooksState.adminOffBy = '';
  hooksState.adminOffReason = '';
  hooksState.adminOffAt = '';
  hooksState.adminNotices = [];
  hooksState.toast = null;
  appliedVersions.clear();
  compiledPages.clear();
  reportedStatus.clear();
  seenFailures.clear();
  appliedWrites.clear();
  pendingRecords = null;
  if (deferTimer) {
    clearTimeout(deferTimer);
    deferTimer = null;
  }
  if (typeof document !== 'undefined' && document.head) {
    const styles = document.head.querySelectorAll('style[data-hook-style]');

    for (const el of styles) {
      el.remove();
    }
  }
  hooksState.versionBump++;
}

/** What a hook was compiled from: its version and its whole source. */
function hookSig(h: HookRecord): string {
  const source = String(h.source || '');
  let hash = 0x811c9dc5;

  for (let i = 0; i < source.length; i++) {
    hash = Math.imul(hash ^ source.charCodeAt(i), 0x01000193) >>> 0;
  }

  return `${ Number(h.version || 1) }:${ Number(h.apiVersion || 1) }:${ source.length }:${ hash.toString(36) }`;
}

/**
 * Tell dev-api a hook's status unless this tab already told it that state of that version: a repeat would only publish
 * /me/hooks again. The words are the first this version failed with; another way it fails is not news.
 */
function reportStatusOnce(id: string, status: { state: string; version?: number; error?: string }): void {
  const said = JSON.stringify([status.state, Number(status.version || 1)]);

  if (reportedStatus.get(id) === said) {
    return;
  }
  reportedStatus.set(id, said);
  reportMyHookStatus(id, status).catch(() => {
    // Not said after all: the next snapshot may say it.
    if (reportedStatus.get(id) === said) {
      reportedStatus.delete(id);
    }
  });
}

/** Write a hook's failure: seen if the person has seen this version fail, however it failed then. */
function setFailure(id: string, next: HookRuntimeStatus): void {
  next.seenFailure = seenFailures.get(id) === next.version;
  hooksState.statuses[id] = next;
}

/**
 * A hook's error after it mounted. The first from a version is written and told to dev-api; any other from the same
 * version (the next error of the same mount, a page drawn again, a chat block re-rendered) changes nothing.
 */
function noteRuntimeError(h: HookRecord, err: Error): void {
  const version = Number(h.version || 1);
  const prev = hooksState.statuses[h.id];

  if (prev && prev.state === 'runtime-error' && prev.version === version) {
    return;
  }
  const message = err.message || String(err);

  hooksState.statuses[h.id] = {
    state: 'runtime-error', version, runtimeError: message, dismissed: false, seenFailure: seenFailures.get(h.id) === version,
  };
  hooksState.versionBump++;
  reportStatusOnce(h.id, { state: 'runtime-error', version: h.version, error: message });
}

/**
 * A hook that compiled: ok, unless this version already failed after it mounted. Compiling it again does not undo
 * that, so its failure is still counted, and still pulses until seen, on every page and not only its own. A failure
 * dev-api refused to keep is told again here, since nothing else would tell it: this version is not mounted again.
 */
function compiledStatus(h: HookRecord): HookRuntimeStatus {
  const version = Number(h.version || 1);
  const prev = hooksState.statuses[h.id];

  if (prev && prev.state === 'runtime-error' && prev.version === version) {
    reportStatusOnce(h.id, { state: 'runtime-error', version: h.version, error: prev.runtimeError });

    return prev;
  }

  return { state: 'ok', version };
}

/** When dev-api saved this write of a hook, in ms, or 0 when the record does not say. */
function savedAt(h: HookRecord): number {
  return Date.parse(String(h.updatedAt || '')) || 0;
}

/**
 * Whether a snapshot is older than one this tab already applied: it names a hook at an earlier version, or at the same
 * version saved earlier (an enable since undone). A hook deleted and made again starts again at version 1, so a lower
 * version saved later is the newer.
 */
function olderThanApplied(records: HookRecord[]): boolean {
  return records.some((h) => {
    const applied = appliedWrites.get(h.id);

    if (!applied) {
      return false;
    }
    const version = Number(h.version || 1);
    const at = savedAt(h);

    if (version !== applied.version) {
      return version < applied.version && !(at > applied.at);
    }

    return Boolean(at && applied.at) && at < applied.at;
  });
}

/** Mark failing hook rows or hung state as seen (stops pill / row pulse), for as long as each hook is at this version. */
export function markHookFailuresSeen(hookId?: string): void {
  hooksState.seenHung = true;
  const ids = hookId ? [hookId].filter((id) => hooksState.statuses[id]) : Object.keys(hooksState.statuses);

  for (const id of ids) {
    const st = hooksState.statuses[id];

    st.seenFailure = true;
    if (st.state === 'failed' || st.state === 'runtime-error') {
      seenFailures.set(id, st.version);
    }
  }
}

/** Dismiss an `F-5` runtime error bar on the current page. */
export function dismissHookRuntimeError(hookId: string): void {
  if (hooksState.statuses[hookId]) {
    hooksState.statuses[hookId].dismissed = true;
    hooksState.versionBump++;
  }
}

/** Normalize raw `/me/hooks` response into `HookRecord[]` (flat fields with `item.meta` fallback). */
export function normalizeHooksList(raw: unknown): HookRecord[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { hooks?: unknown[] }).hooks)
      ? (raw as { hooks: unknown[] }).hooks
      : []);

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'))
    .map((item) => {
      const meta = (item.meta && typeof item.meta === 'object' ? item.meta : {}) as Record<string, unknown>;
      const pick = (key: string): unknown => (item[key] !== undefined ? item[key] : meta[key]);
      const rawKind = pick('kind');
      const kind = rawKind === 'nav' || rawKind === 'module' || rawKind === 'tool' || rawKind === 'chat' || rawKind === 'widget' ? rawKind : 'page';
      const rawPath = pick('path');
      const path = typeof rawPath === 'string' ? normalizeHookPath(rawPath) : '';
      const rawSigil = pick('sigil');
      const rawScope = pick('scope');
      const rawDescription = pick('description');
      const rawContext = pick('context');
      const rawInjectContext = pick('injectContext');
      const rawTitle = pick('title');
      const rawVersion = pick('version');
      const rawEnabled = pick('enabled');
      const rawUnstable = pick('unstable');
      const rawApiVersion = pick('apiVersion');
      const rawSource = pick('source');
      const rawOriginallyNew = pick('originallyNew');
      const rawSavedBy = pick('savedBy');
      const rawFormat = pick('format');
      const rawToolName = pick('toolName');
      const rawToolKind = pick('toolKind');
      const rawImage = pick('image');
      const rawPort = pick('port');
      const rawScheme = pick('scheme');
      const rawWhat = pick('what');
      const rawAdminDisabled = pick('adminDisabled');
      const rawAdminDisabledBy = pick('adminDisabledBy');
      const rawAdminDisabledReason = pick('adminDisabledReason');
      const rawAdminDisabledAt = pick('adminDisabledAt');
      const rawUpdatedAt = pick('updatedAt');

      return {
        id:                  String(item.id),
        kind,
        title:               typeof rawTitle === 'string' && rawTitle ? rawTitle : String(item.id),
        path,
        sigil:               typeof rawSigil === 'string' ? rawSigil.trim() : '',
        scope:               rawScope === 'personal' ? 'personal' : (rawScope === 'workspace' ? 'workspace' : ''),
        description:         typeof rawDescription === 'string' ? rawDescription : '',
        context:             typeof rawContext === 'string' ? rawContext : '',
        injectContext:       rawInjectContext === 'manual' ? 'manual' : 'auto',
        version:             Number(rawVersion || 1),
        enabled:             rawEnabled !== false && !rawAdminDisabled,
        unstable:            Boolean(rawUnstable),
        apiVersion:          rawApiVersion !== undefined ? Number(rawApiVersion) : 1,
        source:              typeof rawSource === 'string' ? rawSource : String(rawSource || ''),
        replaces:            kind === 'page' ? isReplacingStockPath(path) : false,
        originallyNew:       Boolean(rawOriginallyNew),
        savedBy:             typeof rawSavedBy === 'string' ? rawSavedBy : '',
        format:              typeof rawFormat === 'string' ? rawFormat : '',
        toolName:            typeof rawToolName === 'string' ? rawToolName : '',
        toolKind:            typeof rawToolKind === 'string' ? rawToolKind : '',
        image:               typeof rawImage === 'string' ? rawImage : '',
        port:                rawPort !== undefined ? Number(rawPort) : 0,
        scheme:              typeof rawScheme === 'string' ? rawScheme : '',
        what:                typeof rawWhat === 'string' ? rawWhat : '',
        adminDisabled:       Boolean(rawAdminDisabled),
        adminDisabledBy:     typeof rawAdminDisabledBy === 'string' ? rawAdminDisabledBy : '',
        adminDisabledReason: typeof rawAdminDisabledReason === 'string' ? rawAdminDisabledReason : '',
        adminDisabledAt:     typeof rawAdminDisabledAt === 'string' ? rawAdminDisabledAt : '',
        updatedAt:           typeof rawUpdatedAt === 'string' ? rawUpdatedAt : '',
      };
    });
}

/** Hydrate `source` (and missing `path`) via `GET /me/hooks/:id` for enabled hooks omitted from the list payload. */
async function hydrateMissingSources(records: HookRecord[]): Promise<HookRecord[]> {
  const missing = records.filter((h) => h.enabled !== false && h.kind !== 'tool' && !h.source);

  if (missing.length === 0) {
    return records;
  }

  await Promise.all(missing.map(async(hook) => {
    try {
      const detail = await getMyHook(hook.id);
      const body = (detail && typeof detail === 'object' && (detail as { hook?: unknown }).hook && typeof (detail as { hook?: unknown }).hook === 'object'
        ? (detail as { hook: Record<string, unknown> }).hook
        : detail) as Record<string, unknown> | null;

      if (!body || typeof body !== 'object') {
        return;
      }
      const meta = (body.meta && typeof body.meta === 'object' ? body.meta : {}) as Record<string, unknown>;
      const src = body.source !== undefined ? body.source : meta.source;

      if (typeof src === 'string' && src) {
        hook.source = src;
      }
      if (!hook.path) {
        const p = body.path !== undefined ? body.path : meta.path;

        if (typeof p === 'string' && p) {
          hook.path = normalizeHookPath(p);
          hook.replaces = hook.kind === 'page' ? isReplacingStockPath(hook.path) : false;
        }
      }
      if (hook.kind === 'chat') {
        const sig = body.sigil !== undefined ? body.sigil : meta.sigil;
        const desc = body.description !== undefined ? body.description : meta.description;
        const ctxText = body.context !== undefined ? body.context : meta.context;
        const inject = body.injectContext !== undefined ? body.injectContext : meta.injectContext;

        if (!hook.sigil && typeof sig === 'string') {
          hook.sigil = sig.trim();
        }
        if (!hook.description && typeof desc === 'string') {
          hook.description = desc;
        }
        if (!hook.context && typeof ctxText === 'string') {
          hook.context = ctxText;
        }
        if (inject === 'manual' || inject === 'auto') {
          hook.injectContext = inject;
        }
      }
    } catch {
      // Leave source empty so compile reports a clean failure if needed.
    }
  }));

  return records;
}

function showUpdateToast(hook: HookRecord): void {
  const message = hookUpdateToastMessage(hook);

  if (!message) {
    return;
  }
  hooksState.toast = { id: ++toastSeq, message };
}

/**
 * Compile and apply a snapshot of hooks.
 * Never loads `hooks/runtime.ts` when hooks are off or no enabled hooks exist (`R-1`, `S-8`).
 */
export async function applyHooksSnapshot(
  records: HookRecord[],
  opts: {
    activePath?: string;
    isLiveUpdate?: boolean;
    router?: unknown;
    store?: unknown;
  } = {},
): Promise<void> {
  if (olderThanApplied(records)) {
    return;
  }
  for (const h of records) {
    appliedWrites.set(h.id, { version: Number(h.version || 1), at: savedAt(h) });
  }
  const seq = ++snapshotsBegun;

  hooksState.hooks = records;

  const canRun = hooksState.clusterEnabled
    && hooksState.tabState === 'on'
    && !hooksState.cannotRun
    && !hooksState.adminOffBy;

  const enabled = records.filter((h) => h.enabled !== false && !h.adminDisabled && h.kind !== 'tool');

  if (!canRun || enabled.length === 0) {
    snapshotDrawn = seq;
    registerNavHook(null);
    clearHookPages();
    chatHooksBySigil.clear();
    widgetHooksById.clear();
    hooksState.versionBump++;

    return;
  }

  // W-9: defer live redraw while the person is actively typing on the affected page.
  if (opts.isLiveUpdate && isInputBusy()) {
    pendingRecords = records;
    if (!deferTimer) {
      deferTimer = setTimeout(() => {
        deferTimer = null;
        if (pendingRecords) {
          const next = pendingRecords;

          pendingRecords = null;
          void applyHooksSnapshot(next, opts);
        }
      }, INPUT_IDLE_MS);
    }

    return;
  }

  await hydrateMissingSources(records);

  try {
    const runtime = await loadRuntimeChunk();
    const probe = runtime.probeHookRuntime();

    if (!probe.ok) {
      hooksState.cannotRun = probe.reason || 'csp';
      registerNavHook(null);
      clearHookPages();
      chatHooksBySigil.clear();
      widgetHooksById.clear();
      hooksState.versionBump++;

      return;
    }

    const modulesById: Record<string, HookRecord> = {};

    for (const h of enabled) {
      if (h.kind === 'module') {
        modulesById[h.id] = h;
      }
    }

    const uiMod = await import('../ui').catch(() => ({} as Record<string, unknown>));

    // A later snapshot was drawn while this one waited for its sources or the runtime: it is the newer.
    if (seq < snapshotDrawn) {
      return;
    }
    snapshotDrawn = seq;
    // F-6: up only for the hooks' own evaluation and mount, which wait on nothing, and down on the frame after. Up
    // during the chunk fetches above, a load stalled on the network (an outage, then a reload) would count as a hang.
    writeSession(BOOTING_KEY, '1');
    const api = createHookApi({
      vue:          VueRuntime,
      rancherStore: opts.store ?? null,
      rancherFetch: (path, init) => devFetch(path, init as Parameters<typeof devFetch>[1]),
      devApi:       (path, init) => devApiHttp(path, init),
      watch:        (path, cb, watchOpts) => watchApi(path, cb, watchOpts as Parameters<typeof watchApi>[2]),
      tools:        {
        list:          (workspace?: string) => (workspace ? workspaceTools(workspace) : allTools()),
        start:         (workspace: string, kind: string, minutes?: number, values?: Record<string, unknown>) => startTool(workspace, kind as Parameters<typeof startTool>[1], minutes, values),
        renew:         (workspace: string, kind: string, minutes?: number) => renewTool(workspace, kind as Parameters<typeof renewTool>[1], minutes),
        stop:          (workspace: string, kind: string) => stopTool(workspace, kind as Parameters<typeof stopTool>[1]),
        startPersonal: (kind: string, values?: Record<string, unknown>) => startTool('me', kind as Parameters<typeof startTool>[1], undefined, values),
        stopPersonal:  (kind: string) => stopTool('me', kind as Parameters<typeof stopTool>[1]),
      },
      settings:     settingsSource.settings as Record<string, unknown>,
      ui:           uiMod as Record<string, unknown>,
    });

    const ctxBase = {
      vue:     VueRuntime as unknown as Record<string, unknown>,
      api,
      modules: modulesById,
    };

    // Compile modules first so any errors are recorded.
    for (const h of enabled) {
      if (h.kind !== 'module') {
        continue;
      }
      try {
        const res = runtime.evaluateHookModule(h, ctxBase);

        h.unstable = res.unstable;
        hooksState.statuses[h.id] = { state: 'ok', version: Number(h.version || 1) };
      } catch (err) {
        const e = err as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number; reason?: string; missingModule?: string };

        setFailure(h.id, {
          state:              'failed',
          version:            Number(h.version || 1),
          error:              e.message || String(err),
          apiVersionMismatch: Boolean(e.apiVersionMismatch),
          requiredApiVersion: e.requiredApiVersion,
          reason:             e.reason || '',
          missingModule:      e.missingModule || '',
          workbenchVersion:   OUR_VERSION,
          seenFailure:        false,
        });
      }
    }

    // Compile nav hook (at most one active).
    const navHook = enabled.find((h) => h.kind === 'nav');

    if (navHook) {
      try {
        const res = runtime.evaluateNavHook(navHook, ctxBase);

        navHook.unstable = res.unstable;
        registerNavHook(res.transform);
        hooksState.statuses[navHook.id] = { state: 'ok', version: Number(navHook.version || 1) };
        const prevVer = appliedVersions.get(navHook.id);

        if (opts.isLiveUpdate && prevVer !== undefined && prevVer !== Number(navHook.version || 1)) {
          showUpdateToast(navHook);
        }
        appliedVersions.set(navHook.id, Number(navHook.version || 1));
      } catch (err) {
        const e = err as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number; reason?: string; missingModule?: string };

        registerNavHook(null);
        setFailure(navHook.id, {
          state:              'failed',
          version:            Number(navHook.version || 1),
          error:              e.message || String(err),
          apiVersionMismatch: Boolean(e.apiVersionMismatch),
          requiredApiVersion: e.requiredApiVersion,
          reason:             e.reason || '',
          missingModule:      e.missingModule || '',
          workbenchVersion:   OUR_VERSION,
          seenFailure:        false,
        });
        reportStatusOnce(navHook.id, { state: 'failed', version: navHook.version, error: e.message });
      }
    } else {
      registerNavHook(null);
    }

    // Compile page hooks. A page may import any module, so a module that changed compiles every page again.
    clearHookPages();
    const modulesSig = enabled.filter((h) => h.kind === 'module').map((h) => `${ h.id }@${ hookSig(h) }`).sort().join(',');

    for (const h of enabled) {
      if (h.kind !== 'page' || !h.path) {
        continue;
      }
      try {
        const sig = `${ hookSig(h) }|${ modulesSig }`;
        const kept = compiledPages.get(h.id);
        const compiled = kept && kept.sig === sig ? kept.compiled : runtime.compileHookPage(h, {
          ...ctxBase,
          onError: (runtimeErr: Error) => noteRuntimeError(h, runtimeErr),
        });

        compiledPages.set(h.id, { sig, compiled });
        h.unstable = compiled.unstable;
        runtime.injectHookStyle(h.id, compiled.scopedCss);
        registerHookPage(h.path, {
          id:        h.id,
          title:     h.title || h.id,
          version:   h.version || 1,
          replaces:  Boolean(h.replaces),
          component: compiled.component,
        });
        hooksState.statuses[h.id] = compiledStatus(h);
        const prevVer = appliedVersions.get(h.id);

        if (opts.isLiveUpdate && prevVer !== undefined && prevVer !== Number(h.version || 1)) {
          showUpdateToast(h);
        }
        appliedVersions.set(h.id, Number(h.version || 1));
      } catch (err) {
        const e = err as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number; reason?: string; missingModule?: string };

        runtime.removeHookStyle(h.id);
        setFailure(h.id, {
          state:              'failed',
          version:            Number(h.version || 1),
          error:              e.message || String(err),
          apiVersionMismatch: Boolean(e.apiVersionMismatch),
          requiredApiVersion: e.requiredApiVersion,
          reason:             e.reason || '',
          missingModule:      e.missingModule || '',
          workbenchVersion:   OUR_VERSION,
          seenFailure:        false,
        });
        reportStatusOnce(h.id, { state: 'failed', version: h.version, error: e.message });
      }
    }

    // Compile chat hooks (keyed by sigil, with per-sigil renderKey bump and last-working fallback).
    chatHooksBySigil.clear();
    for (const h of enabled) {
      if (h.kind !== 'chat' || !h.sigil) {
        continue;
      }
      const sigil = h.sigil.trim();

      try {
        const compiled = runtime.compileHookChat(h, {
          ...ctxBase,
          onError: (runtimeErr: Error) => noteRuntimeError(h, runtimeErr),
        });

        h.unstable = compiled.unstable;
        runtime.injectHookStyle(h.id, compiled.scopedCss);
        const sig = `${ Number(h.version || 1) }:${ h.source.length }:${ h.source.slice(0, 64) }:${ h.source.slice(-64) }`;
        const prevKey = chatHookRenderKeys.get(sigil);
        const renderKey = !prevKey ? 1 : (prevKey.sig === sig ? prevKey.key : prevKey.key + 1);

        chatHookRenderKeys.set(sigil, { sig, key: renderKey });
        const entry: CompiledChatHookEntry = {
          id:                h.id,
          sigil,
          title:             h.title || h.id,
          version:           Number(h.version || 1),
          renderKey,
          sourceHash:        sig,
          component:         compiled.component,
          rawComponent:      compiled.rawComponent,
          api,
          supportsStreaming: compiled.supportsStreaming,
        };

        chatHooksBySigil.set(sigil, entry);
        lastWorkingChatHooks.set(h.id, entry);
        hooksState.statuses[h.id] = compiledStatus(h);
        const prevVer = appliedVersions.get(h.id);

        if (opts.isLiveUpdate && prevVer !== undefined && prevVer !== Number(h.version || 1)) {
          showUpdateToast(h);
        }
        appliedVersions.set(h.id, Number(h.version || 1));
      } catch (err) {
        const e = err as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number; reason?: string; missingModule?: string };
        const fallback = lastWorkingChatHooks.get(h.id) || null;

        if (fallback) {
          chatHooksBySigil.set(sigil, fallback);
        } else {
          runtime.removeHookStyle(h.id);
        }
        setFailure(h.id, {
          state:              'failed',
          version:            Number(h.version || 1),
          showingVersion:     fallback ? fallback.version : undefined,
          error:              e.message || String(err),
          apiVersionMismatch: Boolean(e.apiVersionMismatch),
          requiredApiVersion: e.requiredApiVersion,
          reason:             e.reason || '',
          missingModule:      e.missingModule || '',
          workbenchVersion:   OUR_VERSION,
          seenFailure:        false,
        });
        reportStatusOnce(h.id, { state: 'failed', version: h.version, error: e.message });
      }
    }

    // Compile widget hooks (keyed by hook id, with renderKey bump and last-working fallback).
    widgetHooksById.clear();
    for (const h of enabled) {
      if (h.kind !== 'widget') {
        continue;
      }
      try {
        const compiled = runtime.compileHookWidget(h, {
          ...ctxBase,
          onError: (runtimeErr: Error) => noteRuntimeError(h, runtimeErr),
        });

        h.unstable = compiled.unstable;
        runtime.injectHookStyle(h.id, compiled.scopedCss);
        const sig = `${ Number(h.version || 1) }:${ h.source.length }:${ h.source.slice(0, 64) }:${ h.source.slice(-64) }`;
        const prevKey = widgetHookRenderKeys.get(h.id);
        const renderKey = !prevKey ? 1 : (prevKey.sig === sig ? prevKey.key : prevKey.key + 1);

        widgetHookRenderKeys.set(h.id, { sig, key: renderKey });
        const entry: CompiledWidgetHookEntry = {
          id:           h.id,
          title:        h.title || h.id,
          version:      Number(h.version || 1),
          renderKey,
          sourceHash:   sig,
          component:    compiled.component,
          rawComponent: compiled.rawComponent,
          api,
        };

        widgetHooksById.set(h.id, entry);
        lastWorkingWidgetHooks.set(h.id, entry);
        hooksState.statuses[h.id] = compiledStatus(h);
        const prevVer = appliedVersions.get(h.id);

        if (opts.isLiveUpdate && prevVer !== undefined && prevVer !== Number(h.version || 1)) {
          showUpdateToast(h);
        }
        appliedVersions.set(h.id, Number(h.version || 1));
      } catch (err) {
        const e = err as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number; reason?: string; missingModule?: string };
        const fallback = lastWorkingWidgetHooks.get(h.id) || null;

        if (fallback) {
          widgetHooksById.set(h.id, fallback);
        } else {
          runtime.removeHookStyle(h.id);
        }
        setFailure(h.id, {
          state:              'failed',
          version:            Number(h.version || 1),
          showingVersion:     fallback ? fallback.version : undefined,
          error:              e.message || String(err),
          apiVersionMismatch: Boolean(e.apiVersionMismatch),
          requiredApiVersion: e.requiredApiVersion,
          reason:             e.reason || '',
          missingModule:      e.missingModule || '',
          workbenchVersion:   OUR_VERSION,
          seenFailure:        false,
        });
        reportStatusOnce(h.id, { state: 'failed', version: h.version, error: e.message });
      }
    }

    hooksState.versionBump++;
  } finally {
    const clearBooting = (): void => {
      writeSession(BOOTING_KEY, '');
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      // Mobile browsers pause rAF while backgrounded; also clear on a macrotask so a background
      // poll followed by a reload does not false-trip the hang guard into "Hooks off".
      const fallback = setTimeout(clearBooting, 0);

      window.requestAnimationFrame(() => {
        clearTimeout(fallback);
        clearBooting();
      });
    } else {
      clearBooting();
    }
  }
}

/** Toggle hooks on/off in this tab without reloading (`design.md` §2.2). */
export async function toggleHooksInTab(on: boolean): Promise<void> {
  hooksState.switching = true;
  try {
    const view = setHooksTabState(typeof window !== 'undefined' ? window : null, on ? 'on' : 'off');

    hooksState.tabState = view.state as 'on' | 'off';
    hooksState.tabSource = on ? 'api' : 'api';
    await applyHooksSnapshot(hooksState.hooks);
  } finally {
    hooksState.switching = false;
  }
}

/** Turn hooks on for everyone (H7 action, admin-only). */
export async function turnHooksOnForEveryone(): Promise<void> {
  await setClusterHooksEnabled(true);
  hooksState.clusterEnabled = true;
  await applyHooksSnapshot(hooksState.hooks);
}

/** Apply `adminOff` and `notices` metadata from a `GET /me/hooks` object payload (`S-12`). */
export function applyHooksPayloadMeta(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return;
  }
  const obj = raw as {
    adminOff?: { allDisabled?: boolean; by?: string; reason?: string; at?: string } | null;
    notices?:  unknown[];
  };

  if ('adminOff' in obj) {
    if (obj.adminOff && obj.adminOff.allDisabled) {
      hooksState.adminOffBy = String(obj.adminOff.by || 'An administrator');
      hooksState.adminOffReason = String(obj.adminOff.reason || '');
      hooksState.adminOffAt = String(obj.adminOff.at || '');
    } else {
      hooksState.adminOffBy = '';
      hooksState.adminOffReason = '';
      hooksState.adminOffAt = '';
    }
  }
  if (Array.isArray(obj.notices)) {
    hooksState.adminNotices = obj.notices
      .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
      .map((n) => ({
        id:        String(n.id || ''),
        action:    String(n.action || ''),
        hookId:    typeof n.hookId === 'string' ? n.hookId : '',
        hookTitle: typeof n.hookTitle === 'string' ? n.hookTitle : '',
        toolKind:  typeof n.toolKind === 'string' ? n.toolKind : '',
        toolLabel: typeof n.toolLabel === 'string' ? n.toolLabel : '',
        workspace: typeof n.workspace === 'string' ? n.workspace : '',
        by:        String(n.by || 'An administrator'),
        reason:    String(n.reason || ''),
        at:        String(n.at || ''),
      }))
      .filter((n) => Boolean(n.id && n.action));
  }
}

/** Refresh hooks list from dev-api (`GET /me/hooks`). */
export async function refreshMyHooks(isLiveUpdate = false): Promise<void> {
  hooksState.loading = !hooksState.ready;
  try {
    const raw = await listMyHooks();

    applyHooksPayloadMeta(raw);
    const list = normalizeHooksList(raw);

    hooksState.loadError = '';
    hooksState.ready = true;
    await applyHooksSnapshot(list, { isLiveUpdate });
  } catch (err) {
    hooksState.loadError = err instanceof Error ? err.message : String(err);
  } finally {
    hooksState.loading = false;
  }
}

/** Open the person's private `Your hooks` workspace (`h-hooks-*`) for editing. */
export async function openHooksWorkspaceFor(hookId = ''): Promise<void> {
  if (hookId) {
    markHookFailuresSeen(hookId);
  }
  const res = await openMyHooksWorkspace(hookId ? { hookId } : {});
  const convId = String(res?.conversation?.id || res?.conversationId || res?.id || '');

  openAgentPanel(convId || undefined);
}

/** Disable or enable one hook and refresh. */
export async function toggleSingleHook(id: string, enabled: boolean): Promise<void> {
  await setMyHookEnabled(id, enabled);
  await refreshMyHooks(true);
}

/** Restore an earlier version of a hook and refresh. */
export async function restoreSingleHookVersion(id: string, version: number): Promise<void> {
  await restoreMyHookVersion(id, version);
  await refreshMyHooks(true);
}

/** Save a hook (`PUT /me/hooks/:id`) and refresh live state. */
export async function saveSingleHook(id: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await putMyHook(id, payload);

  await refreshMyHooks(true);

  return (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
}

/** Delete one hook and refresh. */
export async function deleteSingleHook(id: string): Promise<void> {
  await deleteMyHook(id);
  await refreshMyHooks(true);
}

/** Resolve the current route's page hook descriptor, honoring per-tab "Show the original page" (`P-9`). */
export function resolveActivePageHook(routePath: string): {
  hook:            HookRecord | null;
  descriptor:      Record<string, unknown> | null;
  status:          HookRuntimeStatus | null;
  showingOriginal: boolean;
  replaces:        boolean;
} {
  // Touch versionBump so Vue computed properties re-evaluate whenever hooks update.
  void hooksState.versionBump;
  const norm = normalizeHookPath(routePath);

  if (!norm) {
    return { hook: null, descriptor: null, status: null, showingOriginal: false, replaces: false };
  }

  const descriptor = resolveHookPage(norm) as Record<string, unknown> | null;
  const hook = hooksState.hooks.find((h) => h.kind === 'page' && (h.enabled !== false || h.adminDisabled) && (
    normalizeHookPath(h.path || '') === norm || (descriptor && descriptor.id === h.id)
  )) || null;

  if (!hook) {
    return { hook: null, descriptor: null, status: null, showingOriginal: false, replaces: false };
  }

  const showingOriginal = isOriginalPageShown(norm);
  const status = hooksState.statuses[hook.id] || null;

  return {
    hook,
    descriptor: (showingOriginal || hook.adminDisabled) ? null : descriptor,
    status,
    showingOriginal,
    replaces:   Boolean(hook.replaces),
  };
}

/** Whether hooks are currently allowed to execute in this tab. */
function hooksCanRun(): boolean {
  return hooksState.clusterEnabled
    && hooksState.tabState === 'on'
    && !hooksState.cannotRun
    && !hooksState.adminOffBy;
}

/** Fast reactive check: whether at least one enabled `chat` hook is active in this tab. */
export function hasActiveChatHooks(): boolean {
  void hooksState.versionBump;
  if (!hooksCanRun()) {
    return false;
  }

  return hooksState.hooks.some((h) => h.kind === 'chat' && Boolean(h.sigil) && h.enabled !== false && !h.adminDisabled);
}

/** Reactive list of compiled, active `chat` hook entries in this tab. */
export function activeChatHooks(): CompiledChatHookEntry[] {
  void hooksState.versionBump;
  if (!hooksCanRun()) {
    return [];
  }

  return [...chatHooksBySigil.values()];
}

/** Resolve an active `chat` hook by its `sigil` (respecting `?dev-hooks=off` and admin kill switches). */
export function resolveChatHookBySigil(sigil: string): {
  hook:   HookRecord | null;
  entry:  CompiledChatHookEntry | null;
  status: HookRuntimeStatus | null;
} {
  void hooksState.versionBump;
  const clean = String(sigil || '').trim();

  if (!clean || !hooksCanRun()) {
    return { hook: null, entry: null, status: null };
  }

  const hook = hooksState.hooks.find((h) => (
    h.kind === 'chat'
    && h.sigil === clean
    && h.enabled !== false
    && !h.adminDisabled
  )) || null;

  if (!hook) {
    return { hook: null, entry: null, status: null };
  }

  const entry = chatHooksBySigil.get(clean) || null;
  const status = hooksState.statuses[hook.id] || null;

  return { hook, entry, status };
}

/** Alias for `resolveChatHookBySigil`. */
export const resolveChatHook = resolveChatHookBySigil;

/** Reactive list of compiled, active `widget` hook entries in this tab. */
export function activeWidgetHooks(): CompiledWidgetHookEntry[] {
  void hooksState.versionBump;
  if (!hooksCanRun()) {
    return [];
  }

  return [...widgetHooksById.values()];
}

/** Resolve an active `widget` hook by its `id` (respecting `?dev-hooks=off` and admin kill switches). */
export function resolveWidgetHookById(id: string): {
  hook:   HookRecord | null;
  entry:  CompiledWidgetHookEntry | null;
  status: HookRuntimeStatus | null;
} {
  void hooksState.versionBump;
  const clean = String(id || '').trim();

  if (!clean) {
    return { hook: null, entry: null, status: null };
  }

  const hook = hooksState.hooks.find((h) => h.kind === 'widget' && h.id === clean) || null;

  if (!hook) {
    return { hook: null, entry: null, status: null };
  }

  const status = hooksState.statuses[hook.id] || null;

  if (!hooksCanRun() || hook.enabled === false || hook.adminDisabled) {
    return { hook, entry: null, status };
  }

  const entry = widgetHooksById.get(clean) || null;

  return { hook, entry, status };
}

/** Convenience accessor for a compiled `widget` hook entry by id. */
export function getCompiledWidgetHook(id: string): CompiledWidgetHookEntry | null {
  return resolveWidgetHookById(id).entry;
}

/**
 * Wrap a modal component opened by a chat hook in `createHookErrorBoundary` when the lazy
 * runtime chunk is already loaded (keeps `hooks/runtime.ts` lazy for zero-hook tabs).
 */
export function wrapHookModalComponent(
  innerComponent: Record<string, unknown>,
  opts: { hookId: string; onError?: (err: Error, info?: string) => void },
): Record<string, unknown> {
  if (loadedRuntime && typeof loadedRuntime.createHookErrorBoundary === 'function') {
    return loadedRuntime.createHookErrorBoundary(innerComponent, {
      hookId:  opts.hookId || 'chat-hook',
      vue:     VueRuntime as unknown as Record<string, unknown>,
      onError: opts.onError,
    });
  }

  return innerComponent;
}

/**
 * Start the Live Hooks loader & live watchers for any Workbench user (`D2`, `S-7`, `F-6`, `S-5`, `S-11`).
 * Returns a cleanup function.
 */
export function startHooksLoader(opts: { owner?: string; admin?: boolean } = {}): () => void {
  // S-5: clear caches if owner changed.
  const owner = String(opts.owner || '');

  if (owner && hooksState.lastOwner && hooksState.lastOwner !== owner) {
    clearHooksCache();
  }
  if (owner) {
    hooksState.lastOwner = owner;
  }

  // F-6: if previous load hung during hook boot, start this tab with hooks off ('hung').
  if (readSession(BOOTING_KEY) === '1') {
    writeSession(BOOTING_KEY, '');
    setHooksTabState(typeof window !== 'undefined' ? window : null, 'off');
    hooksState.tabState = 'off';
    hooksState.tabSource = 'hung';
    hooksState.seenHung = false;
  } else {
    hooksState.tabState = readHooksTabState();
  }

  hooksState.clusterEnabled = settingsSource.settings?.hooksEnabled !== false;

  const onActivity = (): void => {
    noteHookUserActivity();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onActivity, true);
    document.addEventListener('pointerdown', onActivity, true);
  }

  // Initial load + live watch via dev-api hub `/me/hooks` and `/settings` (`S-11`).
  void refreshMyHooks(false);
  const stopWatch = watchApi('/me/hooks', (payload: unknown) => {
    hooksState.clusterEnabled = settingsSource.settings?.hooksEnabled !== false;
    if (payload !== undefined && payload !== null) {
      applyHooksPayloadMeta(payload);
      const list = normalizeHooksList(payload);

      hooksState.loadError = '';
      hooksState.ready = true;
      void applyHooksSnapshot(list, { isLiveUpdate: true });
    }
  }, { every: 5000 });

  const stopSettingsWatch = watchApi('/settings', (payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    const raw = (payload as { data?: Record<string, unknown> }).data && typeof (payload as { data?: unknown }).data === 'object'
      ? (payload as { data: Record<string, unknown> }).data
      : (payload as Record<string, unknown>);
    const val = raw.hooksEnabled;
    const nextEnabled = val === false || String(val ?? '').toLowerCase() === 'false' ? false : true;

    if (settingsSource.settings && typeof settingsSource.settings === 'object') {
      settingsSource.settings.hooksEnabled = nextEnabled;
    }
    if (hooksState.clusterEnabled !== nextEnabled) {
      hooksState.clusterEnabled = nextEnabled;
      void applyHooksSnapshot(hooksState.hooks, { isLiveUpdate: true });
    }
  }, { every: 5000 });

  return () => {
    stopWatch?.();
    stopSettingsWatch?.();
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', onActivity, true);
      document.removeEventListener('pointerdown', onActivity, true);
    }
    if (deferTimer) {
      clearTimeout(deferTimer);
      deferTimer = null;
    }
  };
}
