/**
 * Public entry point for Workbench live-hooks Phase 1 internals (`hooks/`).
 *
 * Keeps the runtime adapter lazy (`R-1` / `R-2`): importing this barrel has zero side effects
 * until `initHooksTabState` or `createHookApi` is explicitly called.
 */
export {
  HOOK_API_MAJOR,
  HOOK_API_MINOR,
  HOOK_API_VERSION,
  HOOK_API_SURFACE_V1,
  STOCK_BAR_IDS,
  STOCK_MENU_IDS,
  KEPT_MENU_IDS,
  STOCK_ROUTES,
  deepFreeze,
  createHookStorage,
  createHookApi,
} from './api-adapter';
export type { HookApiDeps, HookVisitGate } from './api-adapter';

export {
  PROTECTED_HOOK_PATHS,
  normalizeHookPath,
  isProtectedHookPath,
  registerHookPage,
  resolveHookPage,
  listHookPages,
  clearHookPages,
  resolvePageOverride,
} from './page-lookup.mjs';

export {
  HOOKS_PARAM,
  HOOKS_KEY,
  HOOKS_VERSION,
  withoutHooksParam,
  withoutHooksParamIn,
  hasHooksParam,
  hooksParam,
  readHooksTabState,
  setHooksTabState,
  initHooksTabState,
} from './tab-state.mjs';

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
} from './surface';
