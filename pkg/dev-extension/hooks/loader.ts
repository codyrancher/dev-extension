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
  reportMyHookStatus,
  setMyHookEnabled,
  restoreMyHookVersion,
  openMyHooksWorkspace,
  setClusterHooksEnabled,
  deleteMyHook,
  OUR_VERSION,
} from '../api';
import { watch as watchApi } from '../events';
import { followHooks } from '../inbox';
import { settingsSource } from '../settings-source';
import { openAgentPanel } from '../overlay';
import { STOCK_ROUTES } from './api-adapter';
import { hostHookApi } from './host-api';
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
import type {
  CompiledHook, HookCompileContext, HookCompileError, HookModuleRun, HookRecord,
} from './runtime';
import type { WorkbenchHookApi } from './surface';

/** A page, chat or widget hook compiled: what its host draws. `renderKey` counts the times it compiled to something new. */
export interface CompiledHookEntry extends CompiledHook {
  id:        string;
  title:     string;
  version:   number;
  renderKey: number;
  api:       WorkbenchHookApi;
}

const HOOK_KINDS = ['nav', 'page', 'module', 'tool', 'chat', 'widget'] as const;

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
/** Whether the person is an administrator, as DevShell knows it: what a hook's `me()` says of them. */
let forAdmin = false;
const appliedVersions = new Map<string, number>();
/**
 * What running each hook's code gave, or threw, and the text it was of: the hook's own, and every module's, since any hook
 * may import any. A hook's code runs once per text and not once per push of /me/hooks, which every status report sends:
 * a widget keeps what is on it, a page that throws in setup is mounted once, and a timer started at a script's top is one
 * timer. A hook that is turned off or gone is forgotten, so turning it on again runs it afresh.
 */
const hookRuns = new Map<string, { sig: string; value?: unknown; error?: unknown }>();
/** The modules' own runs, for the texts of `modulesRunSig`. */
let moduleRuns = new Map<string, HookModuleRun>();
let modulesRunSig = '';
/** Each page, chat and widget hook's last working compile: what a chat block or a widget shows while a newer one fails. */
const compiledHooks = new Map<string, CompiledHookEntry>();
/** The chat and widget hooks drawn now, by sigil and by id; pages and the nav hook have registries of their own. */
const chatHooksBySigil = new Map<string, CompiledHookEntry>();
const widgetHooksById = new Map<string, CompiledHookEntry>();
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
    }).catch((err) => {
      // A chunk the network lost is asked for again by the next snapshot, not refused for the life of the tab.
      runtimePromise = null;
      throw err;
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
  const tag = String(active?.tagName || '').toUpperCase();

  return tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(active?.isContentEditable);
}

/** Record user key/pointer activity for `W-9` redraw deferral. */
export function noteHookUserActivity(now = Date.now()): void {
  lastInteractionAt = now;
}

/** Take away every hook's stylesheet but those of the ids in `keep`. */
function dropHookStyles(keep: Set<string> = new Set()): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }
  for (const el of document.head.querySelectorAll('style[data-hook-style]')) {
    if (!keep.has(el.getAttribute('data-hook-style') || '')) {
      el.remove();
    }
  }
}

/** Nothing of the person's hooks drawn: Workbench's own bar, menu and pages, and no style of a hook left behind. */
function drawNoHooks(): void {
  registerNavHook(null);
  clearHookPages();
  chatHooksBySigil.clear();
  widgetHooksById.clear();
  dropHookStyles();
  hookRuns.clear();
  moduleRuns.clear();
  hooksState.versionBump++;
}

/** Clear all active hook registrations and in-memory state (`S-5` on sign-out / owner switch). */
export function clearHooksCache(): void {
  hooksState.hooks = [];
  hooksState.statuses = {};
  hooksState.originalPaths = {};
  hooksState.adminOffBy = '';
  hooksState.adminOffReason = '';
  hooksState.adminOffAt = '';
  hooksState.adminNotices = [];
  hooksState.toast = null;
  appliedVersions.clear();
  compiledHooks.clear();
  reportedStatus.clear();
  seenFailures.clear();
  appliedWrites.clear();
  pendingRecords = null;
  if (deferTimer) {
    clearTimeout(deferTimer);
    deferTimer = null;
  }
  drawNoHooks();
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

/** A hook that did not compile: kept for the page to show, seen if the person has seen this version fail, and told. */
function noteCompileFailure(h: HookRecord, err: unknown, showing?: CompiledHookEntry): void {
  const e = err as HookCompileError;
  const version = Number(h.version || 1);
  const error = e?.message || String(err);

  hooksState.statuses[h.id] = {
    state:              'failed',
    version,
    showingVersion:     showing?.version,
    error,
    apiVersionMismatch: Boolean(e?.apiVersionMismatch),
    requiredApiVersion: e?.requiredApiVersion,
    reason:             e?.reason || '',
    missingModule:      e?.missingModule || '',
    workbenchVersion:   OUR_VERSION,
    seenFailure:        seenFailures.get(h.id) === version,
  };
  reportStatusOnce(h.id, { state: 'failed', version, error });
}

/** A hook that compiled and is drawn from now on. A live update to another version is said in a toast. */
function noteCompiled(h: HookRecord, isLiveUpdate = false): void {
  const version = Number(h.version || 1);
  const before = appliedVersions.get(h.id);

  hooksState.statuses[h.id] = compiledStatus(h);
  if (isLiveUpdate && before !== undefined && before !== version) {
    hooksState.toast = { id: ++toastSeq, message: hookUpdateToastMessage(h) };
  }
  appliedVersions.set(h.id, version);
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
  reportStatusOnce(h.id, { state: 'runtime-error', version, error: message });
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
    reportStatusOnce(h.id, { state: 'runtime-error', version, error: prev.runtimeError });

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
      const text = (key: string): string => {
        const value = pick(key);

        return typeof value === 'string' ? value : '';
      };
      const kind = HOOK_KINDS.find((k) => k === pick('kind')) || 'page';
      const path = normalizeHookPath(text('path'));
      const scope = text('scope');

      return {
        id:                  String(item.id),
        kind,
        title:               text('title') || String(item.id),
        path,
        sigil:               text('sigil').trim(),
        scope:               scope === 'personal' || scope === 'workspace' ? scope : '',
        description:         text('description'),
        context:             text('context'),
        skill:               text('skill'),
        injectContext:       pick('injectContext') === 'manual' ? 'manual' : 'auto',
        version:             Number(pick('version') || 1),
        enabled:             pick('enabled') !== false && !pick('adminDisabled'),
        unstable:            Boolean(pick('unstable')),
        apiVersion:          Number(pick('apiVersion') ?? 1),
        source:              String(pick('source') || ''),
        replaces:            kind === 'page' && isReplacingStockPath(path),
        originallyNew:       Boolean(pick('originallyNew')),
        savedBy:             text('savedBy'),
        format:              text('format'),
        toolName:            text('toolName'),
        toolKind:            text('toolKind'),
        image:               text('image'),
        port:                Number(pick('port') ?? 0),
        scheme:              text('scheme'),
        what:                text('what'),
        adminDisabled:       Boolean(pick('adminDisabled')),
        adminDisabledBy:     text('adminDisabledBy'),
        adminDisabledReason: text('adminDisabledReason'),
        adminDisabledAt:     text('adminDisabledAt'),
        updatedAt:           text('updatedAt'),
      };
    });
}

/** The source of a record whose list left it out, read by itself. A read that fails leaves none, which does not compile. */
async function hydrateMissingSources(records: HookRecord[]): Promise<void> {
  await Promise.all(records.filter((h) => !h.source).map(async(hook) => {
    const detail = await getMyHook(hook.id).catch(() => null);

    hook.source = normalizeHooksList([{ ...(detail?.hook || detail), id: hook.id }])[0].source;
  }));
}

/** Where Workbench looks for a hook of this kind once it is compiled, or null for one with no place to be. */
function placeOf(h: HookRecord): ((entry: CompiledHookEntry) => void) | null {
  if (h.kind === 'page' && h.path) {
    return (entry) => void registerHookPage(String(h.path), {
      id: h.id, title: h.title || h.id, version: h.version || 1, replaces: Boolean(h.replaces), component: entry.component,
    });
  }
  if (h.kind === 'chat' && h.sigil) {
    return (entry) => void chatHooksBySigil.set(String(h.sigil), entry);
  }
  if (h.kind === 'widget') {
    return (entry) => void widgetHooksById.set(h.id, entry);
  }

  return null;
}

/** What `run` gives for this hook's code, from the last time when its text was the same: thrown again if it threw. */
function runOnce<T>(h: HookRecord, sig: string, run: () => T): T {
  let kept = hookRuns.get(h.id);

  if (kept?.sig !== sig) {
    try {
      kept = { sig, value: run() };
    } catch (error) {
      kept = { sig, error };
    }
    hookRuns.set(h.id, kept);
  }
  if ('error' in kept) {
    throw kept.error;
  }

  return kept.value as T;
}

/**
 * Run what changed and put each enabled hook in its place. One that does not compile takes nothing else with it: the bar,
 * the menu or the page it replaces are Workbench's own, and a chat block or a widget shows its last working version.
 */
function drawHooks(runtime: typeof import('./runtime'), records: HookRecord[], enabled: HookRecord[], ui: Record<string, unknown>, isLiveUpdate = false): void {
  const all = records.filter((h) => h.kind === 'module');
  // One nav hook at most: two would each be handed the other's entries.
  const nav = enabled.find((h) => h.kind === 'nav');
  const modules = Object.fromEntries(all.map((m) => [m.id, m]));
  const modulesSig = all.map((m) => `${ m.id }@${ m.enabled !== false && hookSig(m) }`).sort().join(',');

  if (modulesSig !== modulesRunSig) {
    modulesRunSig = modulesSig;
    moduleRuns = new Map();
  }
  const apiOf = (id: string): WorkbenchHookApi => hostHookApi(id, ui, forAdmin);
  const contextOf = (h: HookRecord): HookCompileContext => ({
    vue:         VueRuntime as unknown as Record<string, unknown>,
    api:         apiOf(h.id),
    apiOf,
    modules,
    moduleCache: moduleRuns,
    onError:     (err) => noteRuntimeError(h, err),
  });
  const styled = new Set<string>();

  registerNavHook(null);
  clearHookPages();
  chatHooksBySigil.clear();
  widgetHooksById.clear();
  // Modules first: one that does not run is said of it, and not only of what imports it.
  for (const h of [...enabled].sort((a, b) => Number(b.kind === 'module') - Number(a.kind === 'module'))) {
    const last = compiledHooks.get(h.id);
    const place = placeOf(h);

    if (!place && h !== nav && h.kind !== 'module') {
      continue;
    }
    const sig = `${ h.kind }|${ hookSig(h) }|${ modulesSig }`;

    try {
      if (h.kind === 'module') {
        h.unstable = runOnce(h, sig, () => runtime.evaluateHookModule(h, contextOf(h))).unstable;
      } else if (h === nav) {
        const { transform, unstable } = runOnce(h, sig, () => runtime.evaluateNavHook(h, contextOf(h)));

        h.unstable = unstable;
        registerNavHook({ ...transform, onError: (err: Error) => noteRuntimeError(h, err) });
      } else if (place) {
        const entry = runOnce<CompiledHookEntry>(h, sig, () => {
          const ctx = contextOf(h);

          return {
            ...runtime.compileHook(h, ctx),
            id: h.id, title: h.title || h.id, version: Number(h.version || 1), renderKey: (last?.renderKey || 0) + 1, api: ctx.api,
          };
        });

        place(entry);
        compiledHooks.set(h.id, entry);
        h.unstable = entry.unstable;
        runtime.injectHookStyle(h.id, entry.scopedCss);
        styled.add(h.id);
      }
      noteCompiled(h, isLiveUpdate && h.kind !== 'module');
    } catch (err) {
      const showing = h.kind === 'chat' || h.kind === 'widget' ? last : undefined;

      if (showing) {
        place?.(showing);
        styled.add(h.id);
      }
      noteCompileFailure(h, err, showing);
    }
  }
  dropHookStyles(styled);
  forgetHooks(records, enabled);
  hooksState.versionBump++;
}

/** Keep nothing of a hook that is gone but its last write (`appliedWrites`), which an older snapshot is told by. */
function forgetHooks(records: HookRecord[], enabled: HookRecord[] = []): void {
  const on = new Set(enabled.map((h) => h.id));
  const listed = new Set(records.map((h) => h.id));
  const prune = (map: Map<string, unknown>, keep: Set<string>): void => [...map.keys()].filter((id) => !keep.has(id)).forEach((id) => map.delete(id));

  prune(hookRuns, on);
  for (const map of [compiledHooks, appliedVersions, reportedStatus, seenFailures]) {
    prune(map, listed);
  }
  for (const id of Object.keys(hooksState.statuses)) {
    if (!listed.has(id)) {
      delete hooksState.statuses[id];
    }
  }
}

/** Take the boot marker down once this frame is drawn. */
function clearBootingSoon(): void {
  const clear = (): void => writeSession(BOOTING_KEY, '');

  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    clear();

    return;
  }
  // Mobile browsers pause rAF while backgrounded; also clear on a macrotask so a background
  // poll followed by a reload does not false-trip the hang guard into "Hooks off".
  const fallback = setTimeout(clear, 0);

  window.requestAnimationFrame(() => {
    clearTimeout(fallback);
    clear();
  });
}

/**
 * Compile and apply a snapshot of hooks.
 * Never loads `hooks/runtime.ts` when hooks are off or no enabled hooks exist (`R-1`, `S-8`).
 */
export async function applyHooksSnapshot(records: HookRecord[], opts: { isLiveUpdate?: boolean } = {}): Promise<void> {
  if (olderThanApplied(records)) {
    return;
  }
  for (const h of records) {
    appliedWrites.set(h.id, { version: Number(h.version || 1), at: savedAt(h) });
  }
  const seq = ++snapshotsBegun;
  const enabled = records.filter((h) => h.enabled !== false && !h.adminDisabled && h.kind !== 'tool');

  hooksState.hooks = records;
  // One still waiting for the person to stop typing is older than this: drawn after it, it would bring back what this drops.
  pendingRecords = null;

  if (!hooksCanRun() || enabled.length === 0) {
    snapshotDrawn = seq;
    drawNoHooks();
    forgetHooks(records);

    return;
  }

  // W-9: defer live redraw while the person is actively typing on the affected page. Only a new version waits: a hook
  // turned off, held or deleted goes at once.
  const drops = [...hookRuns.keys()].some((id) => !enabled.some((h) => h.id === id));

  if (opts.isLiveUpdate && !drops && isInputBusy()) {
    pendingRecords = records;
    deferTimer ||= setTimeout(() => {
      deferTimer = null;
      if (pendingRecords) {
        void applyHooksSnapshot(pendingRecords, opts);
      }
    }, INPUT_IDLE_MS);

    return;
  }

  await hydrateMissingSources(enabled);

  try {
    const runtime = await loadRuntimeChunk();
    const probe = runtime.probeHookRuntime();

    if (!probe.ok) {
      hooksState.cannotRun = probe.reason || 'csp';
      drawNoHooks();

      return;
    }
    const ui = await import('../ui');

    // A later snapshot was drawn while this one waited for its sources or the runtime: it is the newer.
    if (seq < snapshotDrawn) {
      return;
    }
    snapshotDrawn = seq;
    // F-6: up only for the hooks' own evaluation and mount, which wait on nothing, and down on the frame after. Up
    // during the chunk fetches above, a load stalled on the network (an outage, then a reload) would count as a hang.
    writeSession(BOOTING_KEY, '1');
    drawHooks(runtime, records, enabled, ui as Record<string, unknown>, opts.isLiveUpdate);
  } finally {
    clearBootingSoon();
  }
}

/** Toggle hooks on/off in this tab without reloading (`design.md` §2.2). */
export async function toggleHooksInTab(on: boolean): Promise<void> {
  hooksState.switching = true;
  try {
    const view = setHooksTabState(typeof window !== 'undefined' ? window : null, on ? 'on' : 'off');

    hooksState.tabState = view.state as 'on' | 'off';
    hooksState.tabSource = 'api';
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

/** Resolve an active `chat` hook by its `sigil` (respecting `?dev-hooks=off` and admin kill switches). */
export function resolveChatHookBySigil(sigil: string): {
  hook:   HookRecord | null;
  entry:  CompiledHookEntry | null;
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

/** Resolve an active `widget` hook by its `id` (respecting `?dev-hooks=off` and admin kill switches). */
export function resolveWidgetHookById(id: string): {
  hook:   HookRecord | null;
  entry:  CompiledHookEntry | null;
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
  forAdmin = opts.admin === true;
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

  // What a release broke is found here and told in the bell.
  followHooks(hooksState);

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
