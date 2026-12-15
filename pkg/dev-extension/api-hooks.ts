/**
 * Live hooks API (private per-person hooks CRUD, versions, status, context, and admin controls).
 * Split out of api.ts and re-exported there so existing callers keep working unchanged.
 */
import { DEV_API, devFetch } from './api';
import type { Json } from './api';

/** List the current person's live hooks (GET /me/hooks). */
export async function listMyHooks(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks`, { timeoutMs: 10_000 });
}

/** Read one of the current person's live hooks (GET /me/hooks/:id). */
export async function getMyHook(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, { timeoutMs: 10_000 });
}

/** Read version history for one of the current person's live hooks (GET /me/hooks/:id/versions). */
export async function getMyHookVersions(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/versions`, { timeoutMs: 10_000 });
}

/** Read the current person's hook runtime statuses (GET /me/hooks/status). */
export async function getMyHooksStatus(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/status`, { timeoutMs: 10_000 });
}

/** Read the current person's active conversation hooks context bundle (GET /me/hooks/context). */
export async function getMyHooksContext(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/context`, { timeoutMs: 10_000 });
}

export interface PutMyHookPayload extends Record<string, unknown> {
  kind?:          string;
  title?:         string;
  path?:          string;
  sigil?:         string;
  description?:   string;
  context?:       string;
  skill?:         string;
  injectContext?: 'auto' | 'manual';
  source?:        string;
  enabled?:       boolean;
  replaces?:      boolean;
  apiVersion?:    number;
  savedBy?:       string;
}

/** Save a live hook for the current person (PUT /me/hooks/:id). */
export async function putMyHook(id: string, payload: PutMyHookPayload): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, {
    method: 'PUT',
    body:   JSON.stringify(payload),
  });
}

/** Delete one of the current person's live hooks (DELETE /me/hooks/:id). */
export async function deleteMyHook(id: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }`, { method: 'DELETE' });
}

/** Enable or disable one of the current person's live hooks (POST /me/hooks/:id/enable|disable). */
export async function setMyHookEnabled(id: string, enabled: boolean): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ enabled }),
  });
}

/** Restore an earlier version of one of the current person's live hooks (POST /me/hooks/:id/restore). */
export async function restoreMyHookVersion(id: string, version: number): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/restore`, {
    method: 'POST',
    body:   JSON.stringify({ version }),
  });
}

/** Report a hook's client-side compile/mount/runtime status (POST /me/hooks/:id/status). */
export async function reportMyHookStatus(id: string, status: Record<string, unknown>): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/${ encodeURIComponent(id) }/status`, {
    method: 'POST',
    body:   JSON.stringify(status),
  });
}

/** Open or ensure the current person's private hooks workspace (POST /me/hooks/workspace). */
export async function openMyHooksWorkspace(opts: { hookId?: string; prompt?: string } = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/workspace`, {
    method: 'POST',
    body:   JSON.stringify(opts),
  });
}

/** Read the current person's hooks repository sync settings and status (GET /me/hooks/repo). */
export async function readMyHooksRepo(): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/repo`, { timeoutMs: 10_000 });
}

/** Save the current person's hooks repository slug (PUT /me/hooks/repo). */
export async function saveMyHooksRepo(repo: string): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/repo`, {
    method: 'PUT',
    body:   JSON.stringify({ repo }),
  });
}

/** Push all of the current person's hooks to their private GitHub repository (POST /me/hooks/repo/push). */
export async function pushMyHooksRepo(opts: { repo?: string; message?: string } = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/repo/push`, {
    method:    'POST',
    body:      JSON.stringify(opts),
    timeoutMs: 60_000,
  });
}

/** Pull hooks from the current person's private GitHub repository (POST /me/hooks/repo/pull). */
export async function pullMyHooksRepo(opts: { repo?: string } = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/me/hooks/repo/pull`, {
    method:    'POST',
    body:      JSON.stringify(opts),
    timeoutMs: 60_000,
  });
}

/** Toggle cluster-wide hooks enablement (PATCH /settings, admin-only). */
export async function setClusterHooksEnabled(enabled: boolean): Promise<Json> {
  return devFetch(`${ DEV_API }/settings`, {
    method: 'PATCH',
    body:   JSON.stringify({ hooksEnabled: enabled }),
  });
}

/** Fetch Workbench's stock source for a page path when creating an unstable copy (`W-10`, GET /hooks/stock/:path). */
export async function getHookStockSource(routePath: string): Promise<Json> {
  const clean = String(routePath || '').replace(/^\/+|\/+$/g, '');

  return devFetch(`${ DEV_API }/hooks/stock/${ encodeURIComponent(clean) }`, { timeoutMs: 10_000 });
}

/** Cluster-wide hooks summary count for Settings → Hooks (`GET /people/hooks-summary`, admin-only, `S-6`). */
export async function getHooksSummary(): Promise<Json> {
  return devFetch(`${ DEV_API }/people/hooks-summary`, { timeoutMs: 10_000 });
}

/** Metadata-only list of one person's hooks for Settings → People (`GET /people/:id/hooks`, admin-only, `S-6`). */
export async function getPersonHooks(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks`, { timeoutMs: 10_000 });
}

/** Admin turn off or turn back on one hook for a person with a required reason (`S-12`, `D10`). */
export async function adminSetPersonHookEnabled(
  userId: string,
  hookId: string,
  enabled: boolean,
  reason: string,
): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks/${ encodeURIComponent(hookId) }/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ reason }),
  });
}

/** Admin turn off or turn back on all hooks for a person with a required reason (`S-12`). */
export async function adminSetPersonAllHooksEnabled(
  userId: string,
  enabled: boolean,
  reason: string,
): Promise<Json> {
  const action = enabled ? 'enable' : 'disable';

  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/hooks/${ action }`, {
    method: 'POST',
    body:   JSON.stringify({ reason }),
  });
}
