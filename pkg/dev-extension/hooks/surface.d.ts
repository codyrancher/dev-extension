/**
 * Versioned `@workbench/hooks` v1.2 public contract (`live-hooks/spec.md` §5.2, §5.5,
 * `conversation-hooks/spec.md` §4.1, `hook-primitives/spec.md` §5.2).
 *
 * Within a major version this surface only grows. Removing or breaking any member or stock id
 * without bumping the major version fails the Phase 1 surface contract test (`U-2`, `N-5`).
 */

export type HookApiVersion = `1.${number}`;

export type StockBarId =
  | 'my-work'
  | 'workspaces'
  | 'tools'
  | 'automations'
  | 'notes'
  | 'releases'
  | 'conversations'
  | 'settings';

export type StockMenuId =
  | 'home'
  | 'whats-new'
  | 'tour'
  | 'interrupt-duty'
  | 'live'
  | 'hooks'
  | 'login'
  | 'back-to-rancher';

export type KeptMenuId = 'hooks' | 'live' | 'back-to-rancher';

export type StockRouteId =
  | 'workspaces'
  | 'workspace'
  | 'my-work'
  | 'tools'
  | 'settings'
  | 'automations'
  | 'skills'
  | 'automation-edit'
  | 'strata'
  | 'strata-note'
  | 'strata-label'
  | 'releases'
  | 'home'
  | 'setup';

export type HookTabMode = 'on' | 'off';

export type HookTabSource = 'query' | 'session' | 'automation' | 'default' | 'api';

export interface HookTabStateView {
  readonly state: HookTabMode;
  readonly source: HookTabSource;
  readonly version: string;
}

export interface HookMe {
  readonly owner: string;
  readonly principal: string;
  readonly name: string;
  readonly admin: boolean;
}

export interface HookRouteLocation {
  readonly name?: string | symbol | null;
  readonly path: string;
  readonly fullPath: string;
  readonly params: Readonly<Record<string, string | string[]>>;
  readonly query: Readonly<Record<string, string | null | Array<string | null>>>;
  readonly hash?: string;
}

export interface HookRouteRef {
  readonly value: HookRouteLocation;
}

export interface HookRouter {
  readonly push: (to: string | Record<string, unknown>) => Promise<unknown> | void;
  readonly replace: (to: string | Record<string, unknown>) => Promise<unknown> | void;
  readonly resolve: (to: string | Record<string, unknown>) => Readonly<{ readonly href: string; readonly fullPath?: string; readonly name?: string | symbol | null }>;
}

export interface HookRancherApi {
  readonly fetch: (path: string, init?: RequestInit) => Promise<unknown>;
  readonly store: unknown;
}

export interface HookWatchOptions {
  readonly every?: number;
  readonly read?: () => Promise<unknown>;
}

export interface HookPrefsOp {
  readonly op: string;
  readonly path: string;
  readonly value?: unknown;
}

export interface HookPrefsApi {
  readonly get: () => Promise<Record<string, unknown>>;
  readonly patch: (ops: HookPrefsOp[]) => Promise<Record<string, unknown>>;
  readonly onChange: (cb: (prefs: Record<string, unknown>) => void) => () => void;
}

export interface HookStorage {
  readonly get: (key: string) => Promise<unknown>;
  readonly set: (key: string, value: unknown) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
  readonly keys: () => Promise<string[]>;
}

export interface HookWorkspacesApi {
  readonly list: () => Promise<unknown[]>;
  readonly open: (name: string) => Promise<unknown> | void;
  readonly create: (request: Record<string, unknown>) => Promise<unknown>;
}

export interface HookToolsApi {
  readonly list: (workspace?: string) => Promise<unknown[]>;
  readonly start: (workspace: string, kind: string, minutes?: number, values?: Record<string, unknown>) => Promise<unknown>;
  readonly renew: (workspace: string, kind: string, minutes?: number) => Promise<unknown>;
  readonly stop: (workspace: string, kind: string) => Promise<void>;
  /** Start a standing personal tool (`scope: personal`) for the signed-in person. */
  readonly startPersonal: (kind: string, values?: Record<string, unknown>) => Promise<unknown>;
  /** Stop a running personal tool (`scope: personal`) for the signed-in person. */
  readonly stopPersonal: (kind: string) => Promise<void>;
  /** Fetch an HTTP path on a running personal tool (`scope: personal`) through Rancher's service proxy. */
  readonly fetch: (kind: string, path?: string, init?: RequestInit) => Promise<unknown>;
}

export interface HookEventInput {
  readonly source: string;
  readonly type: string;
  readonly title: string;
  readonly summary?: string;
  readonly url?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface HookEventRecord extends HookEventInput {
  readonly id: string;
  readonly owner: string;
  readonly eventName: string;
  readonly at: string;
}

export interface HookEventsApi {
  readonly emit: (event: HookEventInput) => Promise<HookEventRecord>;
  readonly list: (opts?: { source?: string; type?: string; since?: string; limit?: number }) => Promise<HookEventRecord[]>;
  readonly watch: (cb: (events: HookEventRecord[]) => void, opts?: { source?: string; type?: string; every?: number }) => () => void;
}

export interface HookSessionAskInput {
  readonly id?: string;
  readonly source: string;
  readonly label: string;
  readonly reason?: string;
  readonly url: string;
  readonly mode?: 'browser' | 'route';
}

export interface HookSessionAskRecord extends HookSessionAskInput {
  readonly id: string;
  readonly mode: 'browser' | 'route';
  readonly at: string;
}

export interface HookSessionAsksApi {
  readonly raise: (ask: HookSessionAskInput) => Promise<HookSessionAskRecord>;
  readonly ask: (ask: HookSessionAskInput) => Promise<HookSessionAskRecord>;
  readonly list: () => Promise<HookSessionAskRecord[]>;
  readonly clear: (id: string) => Promise<void>;
}

export interface HookAgentApi {
  readonly ask: (prompt: string, opts?: Record<string, unknown>) => Promise<unknown>;
  readonly open: (session?: string) => Promise<void>;
}

export interface HookNarrowRef {
  readonly value: boolean;
}

export interface HookStockRouteDescriptor {
  readonly id: StockRouteId;
  readonly path: string;
  readonly routeName: string;
  readonly alias?: string;
}

export type HookStockRoutes = Readonly<Record<StockRouteId, HookStockRouteDescriptor>>;

export interface HookUnstableApi {
  readonly require: (path: string) => unknown;
}

export interface WorkbenchHookApi {
  readonly version: HookApiVersion;
  readonly vue: unknown;
  readonly router: HookRouter;
  readonly route: HookRouteRef;
  readonly t: (key: string, args?: Record<string, unknown>) => string;
  readonly me: () => Promise<HookMe>;
  readonly rancher: HookRancherApi;
  readonly devApi: (path: string, init?: RequestInit) => Promise<unknown>;
  readonly watch: (path: string, cb: (value: unknown) => void, opts?: HookWatchOptions) => () => void;
  readonly read: (path: string) => Promise<unknown>;
  readonly prefs: HookPrefsApi;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly storage: HookStorage;
  readonly ui: Readonly<Record<string, unknown>>;
  readonly widgets: Readonly<Record<string, unknown>>;
  readonly workspaces: HookWorkspacesApi;
  readonly tools: HookToolsApi;
  readonly events: HookEventsApi;
  readonly sessionAsks: HookSessionAsksApi;
  readonly agent: HookAgentApi;
  readonly connect: (service: string, opts?: Record<string, unknown>) => Promise<boolean>;
  readonly narrow: HookNarrowRef;
  readonly routes: HookStockRoutes;
  readonly unstable: HookUnstableApi;
}

export interface HookNavEntry {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly to?: string | Record<string, unknown>;
  readonly hidden?: boolean;
}

export interface HookPageDescriptor {
  readonly id?: string;
  readonly path: string;
  readonly title?: string;
  readonly component?: unknown;
}

export interface HookConversationAttachment {
  readonly blob: Blob;
  readonly filename?: string;
}

export interface HookConversationSendOptions {
  readonly attachments?: readonly HookConversationAttachment[];
  readonly draftOnly?: boolean;
}

export interface HookConversationSendResult {
  readonly ok: boolean;
  readonly paths: string[];
}

export interface HookConversationUploadResult {
  readonly path: string;
  readonly url: string;
}

export interface HookConversationModalOptions {
  readonly title: string;
  readonly component: unknown;
  readonly props?: Record<string, unknown>;
  readonly size?: 'sm' | 'md' | 'lg' | 'full';
}

export interface HookConversationContext {
  readonly id: string;
  readonly workspace: string;
  readonly cli: 'claude' | 'agy' | string;
  readonly busy: boolean;
  readonly send: (text: string, opts?: HookConversationSendOptions) => Promise<HookConversationSendResult>;
  readonly uploadAttachment: (blob: Blob, filename?: string) => Promise<HookConversationUploadResult>;
  readonly readFileUrl: (path: string) => Promise<string>;
  readonly openModal: (opts: HookConversationModalOptions) => Promise<unknown>;
}

export interface HookChatTurnMeta {
  readonly key: string;
  readonly at: string;
  readonly latest: boolean;
}

export interface HookChatProps<TArgs = Readonly<Record<string, unknown>>> {
  readonly args: TArgs;
  readonly raw: string;
  readonly streaming: boolean;
  readonly turn: HookChatTurnMeta;
  readonly conversation: HookConversationContext;
  readonly api: WorkbenchHookApi;
}

export interface HookChatDescriptor {
  readonly id: string;
  readonly sigil: string;
  readonly title: string;
  readonly version: number;
  readonly component?: unknown;
  readonly supportsStreaming?: boolean;
}

export interface HookWidgetProps<TConfig = Readonly<Record<string, unknown>>> {
  readonly api: WorkbenchHookApi;
  readonly config: TConfig;
  readonly widgetId: string;
}

export interface HookWidgetDescriptor {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly component?: unknown;
}

declare module '@workbench/hooks' {
  export const version: WorkbenchHookApi['version'];
  export const vue: WorkbenchHookApi['vue'];
  export const router: WorkbenchHookApi['router'];
  export const route: WorkbenchHookApi['route'];
  export const t: WorkbenchHookApi['t'];
  export const me: WorkbenchHookApi['me'];
  export const rancher: WorkbenchHookApi['rancher'];
  export const devApi: WorkbenchHookApi['devApi'];
  export const watch: WorkbenchHookApi['watch'];
  export const read: WorkbenchHookApi['read'];
  export const prefs: WorkbenchHookApi['prefs'];
  export const settings: WorkbenchHookApi['settings'];
  export const storage: WorkbenchHookApi['storage'];
  export const ui: WorkbenchHookApi['ui'];
  export const widgets: WorkbenchHookApi['widgets'];
  export const workspaces: WorkbenchHookApi['workspaces'];
  export const tools: WorkbenchHookApi['tools'];
  export const events: WorkbenchHookApi['events'];
  export const sessionAsks: WorkbenchHookApi['sessionAsks'];
  export const agent: WorkbenchHookApi['agent'];
  export const connect: WorkbenchHookApi['connect'];
  export const narrow: WorkbenchHookApi['narrow'];
  export const routes: WorkbenchHookApi['routes'];
  export const unstable: WorkbenchHookApi['unstable'];

  export type {
    HookApiVersion,
    StockBarId,
    StockMenuId,
    KeptMenuId,
    StockRouteId,
    HookTabMode,
    HookTabSource,
    HookTabStateView,
    HookMe,
    HookRouteLocation,
    HookRouteRef,
    HookRouter,
    HookRancherApi,
    HookWatchOptions,
    HookPrefsOp,
    HookPrefsApi,
    HookStorage,
    HookWorkspacesApi,
    HookToolsApi,
    HookEventInput,
    HookEventRecord,
    HookEventsApi,
    HookSessionAskInput,
    HookSessionAskRecord,
    HookSessionAsksApi,
    HookAgentApi,
    HookNarrowRef,
    HookStockRouteDescriptor,
    HookStockRoutes,
    HookUnstableApi,
    WorkbenchHookApi,
    HookNavEntry,
    HookPageDescriptor,
    HookConversationAttachment,
    HookConversationSendOptions,
    HookConversationSendResult,
    HookConversationUploadResult,
    HookConversationModalOptions,
    HookConversationContext,
    HookChatTurnMeta,
    HookChatProps,
    HookChatDescriptor,
    HookWidgetProps,
    HookWidgetDescriptor,
  };
}
