/**
 * Access gate, People management, and project-scoped sharing (PRTB) API.
 * Split out of api.ts and re-exported there so existing callers keep working unchanged.
 */
import { DEV_API, devFetch } from './api';
import type { DevWorkspace, Json } from './api';

// ── Multi-user Phase 5: Access gate, People & All-workspaces scope ───────────────────────────────────

export interface AccessCheckResult {
  allowed: boolean;
  removed?: boolean;
  groupName?: string;
}

/** Check whether the signed-in Rancher user has Workbench access (GET /access/check). */
export async function checkAccess(): Promise<AccessCheckResult> {
  try {
    const res = await devFetch(`${ DEV_API }/access/check`, { timeoutMs: 8_000 });

    if (res && typeof res === 'object' && typeof res.allowed === 'boolean') {
      return {
        allowed:   res.allowed,
        removed:   Boolean(res.removed),
        groupName: String(res.groupName || ''),
      };
    }
  } catch (e: Json) {
    if (Number(e?.status) === 403) {
      return { allowed: false, removed: Boolean(e?.removed), groupName: String(e?.groupName || '') };
    }
  }

  return { allowed: false };
}

/** List every workspace across all people (administrators only, GET /workspaces?scope=all). */
export async function listWorkspacesAll(): Promise<DevWorkspace[]> {
  const res = await devFetch(`${ DEV_API }/workspaces?scope=all`, { timeoutMs: 10_000 });

  return Array.isArray(res?.workspaces) ? res.workspaces : (Array.isArray(res) ? res : []);
}

/** List people and groups with Workbench access (administrators only, GET /people). */
export async function listPeople(): Promise<Json> {
  return devFetch(`${ DEV_API }/people`, { timeoutMs: 10_000 });
}

/** Search Rancher users for Give access combobox (GET /people/search?q=). */
export async function searchRancherUsers(query: string): Promise<Json[]> {
  const res = await devFetch(`${ DEV_API }/people/search?q=${ encodeURIComponent(query) }`, { timeoutMs: 8_000 });

  return Array.isArray(res?.users) ? res.users : (Array.isArray(res) ? res : []);
}

/** Search Rancher groups for Group access combobox (GET /people/groups?q=). */
export async function searchRancherGroups(query: string): Promise<Json[]> {
  const res = await devFetch(`${ DEV_API }/people/groups?q=${ encodeURIComponent(query) }`, { timeoutMs: 8_000 });

  return Array.isArray(res?.groups) ? res.groups : (Array.isArray(res) ? res : []);
}

/** Give one Rancher user access to Workbench (POST /people). */
export async function givePersonAccess(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people`, { method: 'POST', body: JSON.stringify({ userId }) });
}

/** Remove one person's Workbench access with a required reason (DELETE /people/:id). */
export async function removePersonAccess(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }`, {
    method:  'DELETE',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Restore a removed person's Workbench access (POST /people/:id/restore). */
export async function restorePersonAccess(userId: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/restore`, { method: 'POST', body: '{}' });
}

/** Stop a person's agent pod with a required reason (POST /people/:id/stop-agent). */
export async function stopPersonAgent(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/stop-agent`, {
    method:  'POST',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Remove a removed person's kept data with a required reason (DELETE /people/:id/data). */
export async function removePersonData(userId: string, reason: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/data`, {
    method:  'DELETE',
    headers: { 'x-dev-admin-reason': reason },
    body:    JSON.stringify({ reason }),
  });
}

/** Remove one old copy from the adopted person's sheet (DELETE /people/:id/old-copies/:kind). */
export async function removeOldCopy(userId: string, kind: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/${ encodeURIComponent(userId) }/old-copies/${ encodeURIComponent(kind) }`, { method: 'DELETE' });
}

/** Set the Rancher group that has access to Workbench (PUT /people/group). */
export async function setAccessGroup(groupId: string, name?: string): Promise<Json> {
  return devFetch(`${ DEV_API }/people/group`, { method: 'PUT', body: JSON.stringify({ groupId, ...(name ? { name } : {}) }) });
}

/** Stop using the Rancher group for Workbench access (DELETE /people/group). */
export async function clearAccessGroup(): Promise<Json> {
  return devFetch(`${ DEV_API }/people/group`, { method: 'DELETE' });
}

export interface ProjectMemberStockRole {
  kind: 'stock-member' | 'stock-owner' | 'stock-readonly';
  roleTemplateName: string;
  bindingName: string;
}

export interface ProjectMemberEntry {
  userId: string;
  principalId?: string;
  owner?: string;
  displayName: string;
  login: string;
  role: 'collaborator' | 'viewer' | 'none';
  hasWorkbenchAccess?: boolean;
  activeConversations?: number;
  stockRoles?: ProjectMemberStockRole[];
  bindings?: { name: string; roleTemplateName: string; kind: string }[];
}

export interface MembersListResponse {
  projectId: string;
  backingNamespace: string;
  hasHooks?: boolean;
  members: ProjectMemberEntry[];
}

export interface MemberSearchCandidate {
  id: string;
  userId: string;
  principalId: string;
  displayName: string;
  login: string;
  hasAccess?: boolean;
}

/** List current project members and legacy stock-role bindings on the caller's project (GET /members). */
export async function listMembers(): Promise<MembersListResponse> {
  const res = await devFetch(`${ DEV_API }/members`, { timeoutMs: 10_000 });

  return {
    projectId:        String(res?.projectId || ''),
    backingNamespace: String(res?.backingNamespace || ''),
    hasHooks:         Boolean(res?.hasHooks),
    members:          Array.isArray(res?.members) ? res.members : [],
  };
}

/**
 * Search Rancher users for the Members combobox (Q2 (a)):
 * tries Rancher's `/v3/principals?action=search` first so Rancher's own access check runs,
 * and falls back to `GET /members/search?q=` on 403/401.
 */
export async function searchMembers(query: string): Promise<MemberSearchCandidate[]> {
  const q = String(query || '').trim();

  if (!q) {
    return [];
  }
  try {
    const res = await devFetch('/v3/principals?action=search', {
      method:    'POST',
      timeoutMs: 8_000,
      body:      JSON.stringify({ name: q, principalType: 'user' }),
    });
    const list = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);

    return list
      .filter((p: Json) => !p?.principalType || p.principalType === 'user')
      .map((p: Json) => {
        const principalId = String(p?.id || '');
        const login = String(p?.loginName || p?.login || principalId.split('://')[1] || '').trim();
        const displayName = String(p?.name || p?.displayName || login || principalId).trim();
        const userId = String(p?.userId || (principalId.startsWith('local://') ? principalId.slice('local://'.length) : '')).trim();

        return {
          id: principalId || userId || login,
          userId,
          principalId,
          displayName,
          login,
          hasAccess: p?.hasAccess,
        };
      });
  } catch (e: Json) {
    const status = Number(e?.status ?? e?.statusCode ?? 0);

    if (status !== 403 && status !== 401) {
      throw e;
    }
  }
  const fallback = await devFetch(`${ DEV_API }/members/search?q=${ encodeURIComponent(q) }`, { timeoutMs: 8_000 });
  const items = Array.isArray(fallback?.users) ? fallback.users : (Array.isArray(fallback) ? fallback : []);

  return items.map((u: Json) => ({
    id:          String(u?.id || u?.userId || u?.principalId || ''),
    userId:      String(u?.userId || u?.id || ''),
    principalId: String(u?.principalId || (u?.userId ? `local://${ u.userId }` : '')),
    displayName: String(u?.displayName || u?.name || u?.login || ''),
    login:       String(u?.login || u?.username || ''),
    hasAccess:   u?.hasAccess,
  }));
}

/** Notify dev-api immediately after an owner creates/updates/deletes a PRTB (POST /members/notify). */
export async function notifyMembers(payload: Record<string, unknown> = {}): Promise<Json> {
  return devFetch(`${ DEV_API }/members/notify`, {
    method: 'POST',
    body:   JSON.stringify(payload),
  });
}

/** Mark a shared workspace as seen by the current person (POST /workspaces/:w/seen). */
export async function markWorkspaceSeen(name: string): Promise<Json> {
  return devFetch(`${ DEV_API }/workspaces/${ encodeURIComponent(name) }/seen`, {
    method: 'POST',
    body:   '{}',
  });
}

/** List workspaces shared with the current person (GET /workspaces?scope=shared). */
export async function listSharedWorkspaces(): Promise<DevWorkspace[]> {
  const res = await devFetch(`${ DEV_API }/workspaces?scope=shared`, { timeoutMs: 10_000 });

  return Array.isArray(res?.workspaces) ? res.workspaces : (Array.isArray(res) ? res : []);
}

/** Create a ProjectRoleTemplateBinding directly through Rancher as the project owner (N2.4). */
export async function createMemberBinding(opts: {
  projectId: string;
  userId?: string;
  principalId?: string;
  roleTemplateName: 'workbench-collaborator' | 'workbench-viewer';
}): Promise<Json> {
  const projectId = opts.projectId.includes(':') ? opts.projectId : `local:${ opts.projectId }`;
  const body: Record<string, string> = {
    type:           'projectRoleTemplateBinding',
    projectId,
    roleTemplateId: opts.roleTemplateName,
  };

  if (opts.principalId) {
    body.userPrincipalId = opts.principalId;
  } else if (opts.userId) {
    body.userId = opts.userId;
  }

  return devFetch('/v3/projectroletemplatebindings', {
    method: 'POST',
    body:   JSON.stringify(body),
  });
}

/** Delete a ProjectRoleTemplateBinding directly through Rancher as the project owner (N2.4). */
export async function deleteMemberBinding(opts: {
  backingNamespace: string;
  bindingName: string;
}): Promise<Json> {
  const id = `${ opts.backingNamespace }:${ opts.bindingName }`;

  try {
    return await devFetch(`/v3/projectroletemplatebindings/${ encodeURIComponent(id) }`, { method: 'DELETE' });
  } catch (e: Json) {
    if (Number(e?.status) === 404) {
      return {};
    }
    return devFetch(
      `/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(opts.backingNamespace) }/projectroletemplatebindings/${ encodeURIComponent(opts.bindingName) }`,
      { method: 'DELETE' },
    );
  }
}

/**
 * Change a member's PRTB role directly through Rancher as the project owner (N2.4).
 * Patches `roleTemplateName` if Rancher allows it; otherwise creates the replacement binding
 * and deletes the old one so the member never briefly loses access on a promotion.
 */
export async function patchMemberBinding(opts: {
  projectId: string;
  backingNamespace: string;
  bindingName: string;
  userId?: string;
  principalId?: string;
  roleTemplateName: 'workbench-collaborator' | 'workbench-viewer';
}): Promise<Json> {
  try {
    return await devFetch(
      `/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(opts.backingNamespace) }/projectroletemplatebindings/${ encodeURIComponent(opts.bindingName) }`,
      {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/merge-patch+json' },
        body:    JSON.stringify({ roleTemplateName: opts.roleTemplateName }),
      },
    );
  } catch (e: Json) {
    const status = Number(e?.status ?? 0);

    if (status !== 400 && status !== 405 && status !== 422) {
      throw e;
    }
    const created = await createMemberBinding({
      projectId:        opts.projectId,
      userId:           opts.userId,
      principalId:      opts.principalId,
      roleTemplateName: opts.roleTemplateName,
    });

    await deleteMemberBinding({ backingNamespace: opts.backingNamespace, bindingName: opts.bindingName }).catch(() => {});

    return created;
  }
}
