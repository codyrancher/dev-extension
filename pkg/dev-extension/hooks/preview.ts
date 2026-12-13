/**
 * Isolated unsaved-text live preview compiler for `/hooks/<id>` (`W-8`).
 *
 * Compiles editor buffer text in memory using `hooks/runtime.ts` without calling `PUT /me/hooks/:id`,
 * bumping versions, reporting status, or mutating `hooksState` / active hook registries.
 */
import * as VueRuntime from 'vue';
import { createHookApi, deepFreeze } from './api-adapter';
import {
  compileHookChat,
  compileHookPage,
  evaluateHookModule,
  evaluateNavHook,
  probeHookRuntime,
  scopeHookCss,
  type HookRecord,
} from './runtime';
import {
  buildStockBarEntries,
  buildStockMenuEntries,
  resolveNavBar,
  resolveWorkbenchMenu,
} from './nav-surface.mjs';
import { createPreviewConversation } from './chat-templates.mjs';
import type {
  HookConversationContext,
  HookConversationModalOptions,
  WorkbenchHookApi,
} from './surface';

export { createPreviewConversation };

export interface PreviewProblem {
  line:    number;
  message: string;
}

export interface PreviewAttachmentSummary {
  filename: string;
  size:     number;
  type:     string;
  path:     string;
}

export interface PreviewConversationAction {
  kind:        'send' | 'upload';
  text?:       string;
  draftOnly?:  boolean;
  attachments: PreviewAttachmentSummary[];
  at:          string;
}

export interface HookPreviewResult {
  ok:                   boolean;
  component?:           Record<string, unknown> | null;
  scopedCss?:           string;
  navPreview?:          { bar: Record<string, unknown>[]; menu: Record<string, unknown>[] } | null;
  previewConversation?: HookConversationContext | null;
  previewApi?:          WorkbenchHookApi | null;
  sampleArgs?:          unknown;
  supportsStreaming?:   boolean;
  unstable:             boolean;
  problems:             PreviewProblem[];
  errorMessage:         string;
}

function clonePlain(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

/** Extract a 1-based line number from an error message or object when available. */
export function extractErrorLine(err: unknown): number {
  if (err && typeof err === 'object') {
    const e = err as { line?: unknown; loc?: { start?: { line?: unknown } } };

    if (Number.isInteger(Number(e.line)) && Number(e.line) >= 1) {
      return Number(e.line);
    }
    if (Number.isInteger(Number(e.loc?.start?.line)) && Number(e.loc?.start?.line) >= 1) {
      return Number(e.loc?.start?.line);
    }
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const m = /\bline\s+(\d+)\b/i.exec(msg) || /:(\d+)(?::\d+)?\b/.exec(msg);

  return m ? Math.max(1, Number(m[1])) : 1;
}

/**
 * Compile a hook buffer in memory for live preview (`W-8`).
 * Never touches `hooksState`, `registerHookPage`, `registerNavHook`, or `dev-api`.
 */
export function compileHookPreview(
  hook: HookRecord,
  source: string,
  opts: {
    modules?:         Record<string, HookRecord>;
    settings?:        Record<string, unknown>;
    workspace?:       string;
    rancherStore?:    unknown;
    ui?:              Record<string, unknown>;
    sampleArgs?:      unknown;
    onPreviewAction?: (action: PreviewConversationAction) => void;
    onPreviewModal?:  (modal: HookConversationModalOptions & {
      hookId?:       string;
      hookTitle?:    string;
      api?:          WorkbenchHookApi;
      conversation?: HookConversationContext;
    }) => Promise<unknown>;
    onError?:         (err: Error) => void;
  } = {},
): HookPreviewResult {
  const probe = probeHookRuntime();

  if (!probe.ok) {
    const msg = probe.reason === 'csp'
      ? 'Hooks cannot run on this Rancher: its security policy blocks them.'
      : 'Hooks cannot run on this Rancher: it cannot build pages in the browser.';

    return {
      ok:           false,
      unstable:     false,
      problems:     [{ line: 1, message: msg }],
      errorMessage: msg,
    };
  }

  const draft: HookRecord = {
    ...hook,
    source: String(source ?? ''),
  };

  const api = createHookApi({
    vue:          VueRuntime,
    rancherStore: opts.rancherStore ?? null,
    settings:     opts.settings || {},
    ui:           opts.ui || {},
  });

  if (opts.workspace && api.route && typeof api.route === 'object') {
    const routeObj = api.route as { params?: Record<string, string> };

    routeObj.params = { ...(routeObj.params || {}), workspace: opts.workspace };
  }

  const ctx = {
    vue:     VueRuntime as unknown as Record<string, unknown>,
    api,
    modules: opts.modules || {},
    onError: opts.onError,
  };

  try {
    if (draft.kind === 'module') {
      const res = evaluateHookModule(draft, ctx);

      return {
        ok:           true,
        unstable:     res.unstable,
        problems:     [],
        errorMessage: '',
      };
    }

    if (draft.kind === 'nav') {
      const res = evaluateNavHook(draft, ctx);
      const barCtx = { narrow: false, record: true, workspaces: true, settings: opts.settings || {} };
      const menuCtx = { admin: true, hooksShown: true, whatsNewShown: true, labShown: true, loginName: 'You' };
      const bar = resolveNavBar(barCtx, res.transform.bar || null);
      const menu = resolveWorkbenchMenu(menuCtx, res.transform.menu || null);

      return {
        ok:           true,
        navPreview:   { bar, menu },
        unstable:     res.unstable,
        problems:     [],
        errorMessage: '',
      };
    }

    if (draft.kind === 'chat') {
      const compiled = compileHookChat(draft, ctx);
      const previewScopeId = `preview-${ draft.id }`;
      const previewCss = compiled.scopedCss
        ? compiled.scopedCss.replaceAll(`[data-hook-scope="${ draft.id }"]`, `[data-hook-scope="${ previewScopeId }"]`)
        : '';
      const previewConversation = createPreviewConversation({
        workspace:       opts.workspace,
        hookId:          previewScopeId,
        hookTitle:       String(draft.title || draft.id || 'Chat block'),
        api,
        onPreviewAction: opts.onPreviewAction,
        onPreviewModal:  opts.onPreviewModal,
      });
      const frozenSampleArgs = opts.sampleArgs !== undefined && opts.sampleArgs !== null && typeof opts.sampleArgs === 'object'
        ? deepFreeze(clonePlain(opts.sampleArgs))
        : opts.sampleArgs;

      return {
        ok:                  true,
        component:           compiled.component,
        scopedCss:           previewCss || scopeHookCss('', previewScopeId),
        previewConversation,
        previewApi:          api,
        sampleArgs:          frozenSampleArgs,
        supportsStreaming:   compiled.supportsStreaming,
        unstable:            compiled.unstable,
        problems:            [],
        errorMessage:        '',
      };
    }

    const compiled = compileHookPage(draft, ctx);
    const previewScopeId = `preview-${ draft.id }`;
    const previewCss = compiled.scopedCss
      ? compiled.scopedCss.replaceAll(`[data-hook-scope="${ draft.id }"]`, `[data-hook-scope="${ previewScopeId }"]`)
      : '';

    return {
      ok:           true,
      component:    compiled.component,
      scopedCss:    previewCss || scopeHookCss('', previewScopeId),
      unstable:     compiled.unstable,
      problems:     [],
      errorMessage: '',
    };
  } catch (err) {
    const e = err as Error & { errors?: Array<{ line?: number; message?: string }> };
    const message = e?.message || String(err);
    const problems: PreviewProblem[] = Array.isArray(e?.errors) && e.errors.length > 0
      ? e.errors.map((item) => ({
        line:    Number(item?.line) >= 1 ? Number(item.line) : 1,
        message: String(item?.message || message),
      }))
      : [{ line: extractErrorLine(err), message }];

    return {
      ok:           false,
      unstable:     false,
      problems,
      errorMessage: message,
    };
  }
}

/** Snapshot default stock bar & menu entries for the nav preview dock. */
export function stockNavPreviewEntries(settings: Record<string, unknown> = {}) {
  return {
    bar:  buildStockBarEntries({ narrow: false, record: true, workspaces: true, settings }),
    menu: buildStockMenuEntries({ admin: true, hooksShown: true, whatsNewShown: true, labShown: true, loginName: 'You' }),
  };
}
