/**
 * Lazy, deeply frozen `@workbench/hooks` v1.0 runtime adapter (`live-hooks/phase1-plan.md` §2.3).
 *
 * `createHookApi(deps)` is never invoked at module evaluation time (`R-1` / `R-2`): Phase 1 loads
 * no hook compiler or runtime on normal page boot. When called by Phase 2 or by unit tests, it
 * constructs a deeply frozen v1 surface exposing only the public contract in `hooks/surface.d.ts`,
 * strips any secret/internal fields, and gates writes behind `visit-gate.mjs`.
 */
import { pageVisit } from '../visit-gate.mjs';
import type {
  HookAgentApi,
  HookApiVersion,
  HookMe,
  HookNarrowRef,
  HookPrefsApi,
  HookPrefsOp,
  HookRancherApi,
  HookRouteLocation,
  HookRouteRef,
  HookRouter,
  HookStockRoutes,
  HookStorage,
  HookToolsApi,
  HookWatchOptions,
  HookWorkspacesApi,
  KeptMenuId,
  StockBarId,
  StockMenuId,
  WorkbenchHookApi,
} from './surface';

export const HOOK_API_MAJOR = 1;
export const HOOK_API_MINOR = 1;
export const HOOK_API_VERSION: HookApiVersion = '1.1';

/** Locked bar entry ids (`live-hooks/spec.md` §5.2, `N-5`). */
export const STOCK_BAR_IDS: readonly StockBarId[] = Object.freeze([
  'my-work',
  'workspaces',
  'conversations',
  'automations',
  'tools',
  'notes',
  'releases',
  'settings',
]);

/** Locked Workbench menu entry ids (`live-hooks/spec.md` §5.2, `N-5`). */
export const STOCK_MENU_IDS: readonly StockMenuId[] = Object.freeze([
  'home',
  'whats-new',
  'tour',
  'interrupt-duty',
  'live',
  'hooks',
  'login',
  'back-to-rancher',
]);

/** Workbench menu entries that a `nav` hook can never hide, remove, or rename. */
export const KEPT_MENU_IDS: readonly KeptMenuId[] = Object.freeze([
  'hooks',
  'live',
  'back-to-rancher',
]);

/** All 14 stock child routes under `dev-c-cluster` (`config/constants.ts`, `routing/index.ts`). */
export const STOCK_ROUTES: HookStockRoutes = deepFreeze({
  workspaces:       { id: 'workspaces', path: 'workspaces', routeName: 'dev-c-cluster-workspaces' },
  workspace:        { id: 'workspace', path: 'workspaces/:workspace', routeName: 'dev-c-cluster-workspaces-workspace' },
  'my-work':        { id: 'my-work', path: 'my-work', routeName: 'dev-c-cluster-my-work' },
  tools:            { id: 'tools', path: 'tools', routeName: 'dev-c-cluster-tools' },
  settings:         { id: 'settings', path: 'settings', routeName: 'dev-c-cluster-settings' },
  automations:      { id: 'automations', path: 'automations', routeName: 'dev-c-cluster-automations' },
  skills:           { id: 'skills', path: 'skills', routeName: 'dev-c-cluster-skills' },
  'automation-edit': { id: 'automation-edit', path: 'automations/edit/:name?', routeName: 'dev-c-cluster-agent-edit' },
  strata:           { id: 'strata', path: 'strata', routeName: 'dev-c-cluster-strata' },
  'strata-note':    { id: 'strata-note', path: 'strata/note/:id', routeName: 'dev-c-cluster-strata-note' },
  'strata-label':   { id: 'strata-label', path: 'strata/label/:id', routeName: 'dev-c-cluster-strata-label' },
  releases:         { id: 'releases', path: 'releases', routeName: 'dev-c-cluster-releases' },
  home:             { id: 'home', path: 'home', routeName: 'dev-c-cluster-home' },
  setup:            { id: 'setup', path: 'setup', routeName: 'dev-c-cluster-setup' },
});

/**
 * Machine-readable v1.1 contract manifest (`U-2`): lists every top-level member, its kind, and
 * nested method names/arities so contract tests fail on any accidental removal or breaking change.
 */
export const HOOK_API_SURFACE_V1 = deepFreeze({
  major:   HOOK_API_MAJOR,
  minor:   HOOK_API_MINOR,
  version: HOOK_API_VERSION,
  members: {
    version:    { kind: 'string' },
    vue:        { kind: 'unknown' },
    router:     { kind: 'object', methods: { push: 1, replace: 1, resolve: 1 } },
    route:      { kind: 'ref', props: ['value'] },
    t:          { kind: 'function', arity: 2 },
    me:         { kind: 'function', arity: 0 },
    rancher:    { kind: 'object', methods: { fetch: 2 }, props: ['store'] },
    devApi:     { kind: 'function', arity: 2 },
    watch:      { kind: 'function', arity: 3 },
    read:       { kind: 'function', arity: 1 },
    prefs:      { kind: 'object', methods: { get: 0, patch: 1, onChange: 1 } },
    settings:   { kind: 'object' },
    storage:    { kind: 'object', methods: { get: 1, set: 2, delete: 1, keys: 0 } },
    ui:         { kind: 'object' },
    widgets:    { kind: 'object' },
    workspaces: { kind: 'object', methods: { list: 0, open: 1, create: 1 } },
    tools:      { kind: 'object', methods: { list: 1, start: 4, renew: 3, stop: 2 } },
    agent:      { kind: 'object', methods: { ask: 2, open: 1 } },
    connect:    { kind: 'function', arity: 2 },
    narrow:     { kind: 'ref', props: ['value'] },
    routes:     { kind: 'object' },
    unstable:   { kind: 'object', methods: { require: 1 } },
  },
});

const SECRET_KEY_RE = /(?:token|secret|password|passwd|credential|authorization|cookie|privatekey|apikey|kubeconfig)/i;

/** Recursively freeze plain objects and arrays, skipping host/exotic instances and cycles. */
export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): Readonly<T> {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
    return value;
  }
  const obj = value as unknown as object;

  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);

  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item, seen);
    }

    return Object.freeze(value);
  }

  const proto = Object.getPrototypeOf(obj);
  const isPlain = proto === Object.prototype || proto === null;

  if (!isPlain) {
    return value;
  }

  for (const key of Object.keys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);

    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }

  return Object.freeze(value);
}

/** Return a shallow-sanitized, deeply frozen snapshot of non-secret plain settings. */
function sanitizeSettings(raw: unknown): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return Object.freeze(out);
  }

  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(key)) {
      continue;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      out[key] = sanitizeSettings(val);
    } else if (Array.isArray(val)) {
      out[key] = Object.freeze([...val]);
    } else if (typeof val !== 'function') {
      out[key] = val;
    }
  }

  return Object.freeze(out);
}

/** Clone JSON-serializable values defensively so storage callers cannot mutate internal state. */
function cloneStorageValue(value: unknown): unknown {
  if (value === undefined || value === null || typeof value !== 'object') {
    return value;
  }
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}

/** Phase 1 in-memory per-hook storage stub (wired to `<home>/hooks/` in Phase 2). */
export function createHookStorage(): HookStorage {
  const map = new Map<string, unknown>();

  return Object.freeze({
    get: async(key: string): Promise<unknown> => {
      const k = String(key);

      return map.has(k) ? cloneStorageValue(map.get(k)) : undefined;
    },
    set: async(key: string, value: unknown): Promise<void> => {
      map.set(String(key), cloneStorageValue(value));
    },
    delete: async(key: string): Promise<void> => {
      map.delete(String(key));
    },
    keys: async(): Promise<string[]> => [...map.keys()],
  });
}

export interface HookVisitGate {
  visited?: () => boolean;
  whenVisited: () => Promise<unknown>;
}

export interface HookApiDeps {
  vue?: unknown;
  router?: Partial<HookRouter>;
  getRoute?: () => Partial<HookRouteLocation> | null | undefined;
  t?: (key: string, args?: Record<string, unknown>) => string;
  me?: () => Promise<Partial<HookMe>> | Partial<HookMe>;
  rancherFetch?: (path: string, init?: RequestInit) => Promise<unknown>;
  rancherStore?: unknown;
  devApi?: (path: string, init?: RequestInit) => Promise<unknown>;
  watch?: (path: string, cb: (value: unknown) => void, opts?: HookWatchOptions) => () => void;
  read?: (path: string) => Promise<unknown>;
  prefs?: Partial<HookPrefsApi>;
  settings?: Record<string, unknown>;
  storage?: HookStorage;
  ui?: Record<string, unknown>;
  widgets?: Record<string, unknown>;
  workspaces?: Partial<HookWorkspacesApi>;
  tools?: Partial<HookToolsApi>;
  agent?: Partial<HookAgentApi>;
  connect?: (service: string, opts?: Record<string, unknown>) => Promise<boolean>;
  isNarrow?: () => boolean;
  visitGate?: HookVisitGate;
  unstableRequire?: (path: string) => unknown;
}

function isWriteMethod(init?: RequestInit): boolean {
  const method = String(init?.method || 'GET').toUpperCase();

  return method !== 'GET' && method !== 'HEAD';
}

function defaultRouteLocation(): HookRouteLocation {
  return Object.freeze({
    name:     null,
    path:     '',
    fullPath: '',
    params:   Object.freeze({}),
    query:    Object.freeze({}),
    hash:     '',
  });
}

function normalizeRouteLocation(raw: Partial<HookRouteLocation> | null | undefined): HookRouteLocation {
  if (!raw || typeof raw !== 'object') {
    return defaultRouteLocation();
  }

  return Object.freeze({
    name:     raw.name ?? null,
    path:     String(raw.path || ''),
    fullPath: String(raw.fullPath || raw.path || ''),
    params:   Object.freeze({ ...(raw.params || {}) }),
    query:    Object.freeze({ ...(raw.query || {}) }),
    hash:     String(raw.hash || ''),
  });
}

function createCopyObject(raw: Record<string, unknown> | undefined): Readonly<Record<string, unknown>> {
  if (!raw || typeof raw !== 'object') {
    return Object.freeze({});
  }

  return Object.freeze({ ...raw });
}

/**
 * Construct a deeply frozen `@workbench/hooks` v1.0 API object over injected or default runtime
 * dependencies. Only the 22 v1 public members are exposed; internal fields, tokens, and secrets
 * are never forwarded.
 */
export function createHookApi(deps: HookApiDeps = {}): WorkbenchHookApi {
  const gate: HookVisitGate = deps.visitGate || pageVisit();

  const router: HookRouter = Object.freeze({
    push: (to: string | Record<string, unknown>) => deps.router?.push?.(to),
    replace: (to: string | Record<string, unknown>) => deps.router?.replace?.(to),
    resolve: (to: string | Record<string, unknown>) => {
      const resolved = deps.router?.resolve?.(to);

      return Object.freeze({
        href:     String(resolved?.href || '#'),
        fullPath: resolved?.fullPath !== undefined ? String(resolved.fullPath) : undefined,
        name:     resolved?.name ?? null,
      });
    },
  });

  const route: HookRouteRef = Object.freeze({
    get value(): HookRouteLocation {
      return normalizeRouteLocation(deps.getRoute ? deps.getRoute() : null);
    },
  });

  const t = (key: string, args?: Record<string, unknown>): string => {
    if (typeof deps.t === 'function') {
      return String(deps.t(key, args));
    }

    return String(key);
  };

  const me = async(): Promise<HookMe> => {
    const raw = deps.me ? await deps.me() : {};

    return Object.freeze({
      owner:     String(raw?.owner || ''),
      principal: String(raw?.principal || ''),
      name:      String(raw?.name || ''),
      admin:     Boolean(raw?.admin),
    });
  };

  const rancher: HookRancherApi = Object.freeze({
    fetch: async(path: string, init?: RequestInit): Promise<unknown> => {
      if (typeof deps.rancherFetch !== 'function') {
        throw new Error('rancher.fetch is not available in this context');
      }

      return deps.rancherFetch(path, init);
    },
    store: deps.rancherStore ?? null,
  });

  const devApi = async(path: string, init?: RequestInit): Promise<unknown> => {
    if (typeof deps.devApi !== 'function') {
      throw new Error('devApi is not available in this context');
    }
    if (isWriteMethod(init)) {
      await gate.whenVisited();
    }

    return deps.devApi(path, init);
  };

  const watch = (path: string, cb: (value: unknown) => void, opts?: HookWatchOptions): (() => void) => {
    if (typeof deps.watch !== 'function') {
      return () => undefined;
    }

    return deps.watch(path, cb, opts);
  };

  const read = async(path: string): Promise<unknown> => {
    if (typeof deps.read !== 'function') {
      throw new Error('read is not available in this context');
    }

    return deps.read(path);
  };

  const prefs: HookPrefsApi = Object.freeze({
    get: async(): Promise<Record<string, unknown>> => {
      if (typeof deps.prefs?.get !== 'function') {
        return {};
      }

      return deps.prefs.get();
    },
    patch: async(ops: HookPrefsOp[]): Promise<Record<string, unknown>> => {
      if (typeof deps.prefs?.patch !== 'function') {
        throw new Error('prefs.patch is not available in this context');
      }
      await gate.whenVisited();

      return deps.prefs.patch(ops);
    },
    onChange: (cb: (next: Record<string, unknown>) => void): (() => void) => {
      if (typeof deps.prefs?.onChange !== 'function') {
        return () => undefined;
      }

      return deps.prefs.onChange(cb);
    },
  });

  const storage: HookStorage = deps.storage ? Object.freeze({
    get:    (key: string) => deps.storage!.get(key),
    set:    (key: string, value: unknown) => deps.storage!.set(key, value),
    delete: (key: string) => deps.storage!.delete(key),
    keys:   () => deps.storage!.keys(),
  }) : createHookStorage();

  const workspaces: HookWorkspacesApi = Object.freeze({
    list: async(): Promise<unknown[]> => {
      if (typeof deps.workspaces?.list !== 'function') {
        return [];
      }

      return deps.workspaces.list();
    },
    open: (name: string) => deps.workspaces?.open?.(name),
    create: async(request: Record<string, unknown>): Promise<unknown> => {
      if (typeof deps.workspaces?.create !== 'function') {
        throw new Error('workspaces.create is not available in this context');
      }
      await gate.whenVisited();

      return deps.workspaces.create(request);
    },
  });

  const tools: HookToolsApi = Object.freeze({
    list: async(workspace?: string): Promise<unknown[]> => {
      if (typeof deps.tools?.list !== 'function') {
        return [];
      }

      return deps.tools.list(workspace);
    },
    start: async(workspace: string, kind: string, minutes?: number, values?: Record<string, unknown>): Promise<unknown> => {
      if (typeof deps.tools?.start !== 'function') {
        throw new Error('tools.start is not available in this context');
      }
      await gate.whenVisited();

      return deps.tools.start(workspace, kind, minutes, values);
    },
    renew: async(workspace: string, kind: string, minutes?: number): Promise<unknown> => {
      if (typeof deps.tools?.renew !== 'function') {
        throw new Error('tools.renew is not available in this context');
      }
      await gate.whenVisited();

      return deps.tools.renew(workspace, kind, minutes);
    },
    stop: async(workspace: string, kind: string): Promise<void> => {
      if (typeof deps.tools?.stop !== 'function') {
        throw new Error('tools.stop is not available in this context');
      }
      await gate.whenVisited();

      return deps.tools.stop(workspace, kind);
    },
  });

  const agent: HookAgentApi = Object.freeze({
    ask: async(prompt: string, opts?: Record<string, unknown>): Promise<unknown> => {
      if (typeof deps.agent?.ask !== 'function') {
        throw new Error('agent.ask is not available in this context');
      }
      await gate.whenVisited();

      return deps.agent.ask(prompt, opts);
    },
    open: async(session?: string): Promise<void> => {
      if (typeof deps.agent?.open !== 'function') {
        return;
      }

      return deps.agent.open(session);
    },
  });

  const connect = async(service: string, opts?: Record<string, unknown>): Promise<boolean> => {
    if (typeof deps.connect !== 'function') {
      return false;
    }

    return deps.connect(service, opts);
  };

  const narrow: HookNarrowRef = Object.freeze({
    get value(): boolean {
      return Boolean(deps.isNarrow ? deps.isNarrow() : false);
    },
  });

  const unstable = Object.freeze({
    require: (path: string): unknown => {
      if (typeof deps.unstableRequire === 'function') {
        return deps.unstableRequire(path);
      }

      throw new Error(`unstable.require("${ String(path) }") is not enabled yet`);
    },
  });

  const hostVue = deps.vue ?? (typeof window !== 'undefined' ? (window as unknown as { Vue?: unknown }).Vue ?? null : null);

  return Object.freeze({
    version:  HOOK_API_VERSION,
    vue:      hostVue,
    router,
    route,
    t,
    me,
    rancher,
    devApi,
    watch,
    read,
    prefs,
    settings: sanitizeSettings(deps.settings),
    storage,
    ui:       createCopyObject(deps.ui),
    widgets:  createCopyObject(deps.widgets),
    workspaces,
    tools,
    agent,
    connect,
    narrow,
    routes:   STOCK_ROUTES,
    unstable,
  });
}
