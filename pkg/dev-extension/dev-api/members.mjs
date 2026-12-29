// Members API helpers: listing project members + legacy stock roles (N2.10), non-admin user search fallback (Q2a),
// immediate sync/notify audit & bell items, shared-workspace seen state, and share bell / ended-transcript readers
// (multi-user phase 6, P6.4; designs/multi-user/phase6-plan.md §2.4, §3 P6.4).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `members` or `MEMBERS_`.
import { personIdCanonical, personIdValid } from '../person-id.mjs';
import {
  PROJECT_MEMBERS_BELL_FILE, PROJECT_MEMBERS_ENDED_FILE, projectMembersBellText, projectMembersWriteBellItem,
} from './project-members.mjs';

export const MEMBERS_SEEN_FILE = 'shared-seen.json';
const MEMBERS_SYSTEM_USER_RE = /^(?:system[:_-]|cattle-|cluster-|project-|fleet-)/i;

function membersReadJson(fs, file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function membersWriteJson(fs, path, file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.tmp-${ process.pid }-${ Date.now() }`;

  fs.writeFileSync(tmp, `${ JSON.stringify(value, null, 2) }\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** Whether a Rancher Management User is an internal system account or disabled and must be excluded from search. */
export function membersIsSystemUser(user) {
  if (!user || typeof user !== 'object') {
    return true;
  }
  if (user.enabled === false || user.isSystem === true) {
    return true;
  }
  const uid = String(user.metadata?.name || user.id || '').trim();
  const username = String(user.username || '').trim();
  const displayName = String(user.displayName || user.name || '').trim();
  const principals = Array.isArray(user.principalIds) ? user.principalIds.map((p) => String(p || '')) : [];

  if (!uid || MEMBERS_SYSTEM_USER_RE.test(uid)) {
    return true;
  }
  if (username && MEMBERS_SYSTEM_USER_RE.test(username)) {
    return true;
  }
  if (displayName && /^system\b/i.test(displayName) && principals.some((p) => p.startsWith('system://'))) {
    return true;
  }
  if (principals.length > 0 && principals.every((p) => p.startsWith('system://'))) {
    return true;
  }

  return false;
}

/**
 * Fallback Rancher user search for `GET /members/search?q=` when Rancher returns 403 to non-admin principal search (Q2a).
 * Filters out system accounts and the caller, and annotates whether each person already has Workbench access.
 */
export function membersSearchUsers({
  users = [], records = [], callerUserId = '', query = '', limit = 25,
}) {
  const q = String(query || '').trim().toLowerCase();
  const selfId = String(callerUserId || '').trim();
  const activeRecords = new Set(
    (records || []).filter((r) => r?.userId && r?.state !== 'removed').map((r) => String(r.userId)),
  );
  const out = [];

  for (const user of users || []) {
    if (membersIsSystemUser(user)) {
      continue;
    }
    const userId = String(user.metadata?.name || user.id || '').trim();

    if (!userId || userId === selfId) {
      continue;
    }
    const username = String(user.username || '').trim();
    const displayName = String(user.displayName || user.name || username || userId).trim();
    const principals = Array.isArray(user.principalIds) ? user.principalIds.map((p) => String(p || '')) : [];
    const principalId = principals.find((p) => p && !p.startsWith('system://')) || `local://${ userId }`;

    if (q) {
      const hay = `${ userId } ${ username } ${ displayName } ${ principalId }`.toLowerCase();

      if (!hay.includes(q)) {
        continue;
      }
    }
    out.push({
      userId,
      username,
      displayName,
      principalId,
      hasWorkbenchAccess: activeRecords.has(userId),
    });
  }
  out.sort((a, b) => Number(b.hasWorkbenchAccess) - Number(a.hasWorkbenchAccess) ||
    a.displayName.localeCompare(b.displayName) ||
    a.userId.localeCompare(b.userId));

  return { users: out.slice(0, Math.max(1, Math.min(100, Number(limit) || 25))) };
}

/**
 * Build the `GET /members` response for the caller's own Rancher project:
 * `{ ownerUserId, owner, projectId, backingNamespace, members, stockMembers }`.
 */
export function membersListForOwner({
  ownerUserId, memberships, users = [], records = [], activeConvsByUser = null,
}) {
  const uid = String(ownerUserId || '').trim();
  const owner = uid && personIdValid(uid) ? personIdCanonical(uid) : '';
  const entry = (uid && memberships?.byOwnerUserId?.get(uid)) || (owner && memberships?.byOwner?.get(owner)) || null;
  const userById = new Map((users || []).map((u) => [String(u?.metadata?.name || u?.id || ''), u]));
  const activeRecords = new Set(
    (records || []).filter((r) => r?.userId && r?.state !== 'removed').map((r) => String(r.userId)),
  );
  const enrich = (m) => {
    const u = userById.get(m.userId);
    const username = String(u?.username || '').trim();
    const displayName = String(u?.displayName || u?.name || username || m.userId).trim();
    const activeConversations = activeConvsByUser ? Number(activeConvsByUser.get(m.userId) || 0) : 0;

    return {
      userId:              m.userId,
      owner:               m.owner,
      username,
      displayName,
      role:                m.role,
      hasWorkbenchAccess:  activeRecords.has(m.userId),
      activeConversations,
      bindings:            m.bindings || [],
      stockRoles:          m.stockRoles || [],
    };
  };
  const all = (entry?.members || []).map(enrich);

  return {
    ownerUserId:      uid,
    owner,
    projectId:        String(entry?.projectId || ''),
    backingNamespace: String(entry?.backingNamespace || ''),
    members:          all.filter((m) => m.role === 'collaborator' || m.role === 'viewer'),
    stockMembers:     all.filter((m) => m.stockRoles.length > 0),
  };
}

/** Format share bell text for `POST /members/notify` (design.md §8.2–8.4). */
export function membersNotifyText({
  action, ownerName, toRole = '', endedCount = 0,
}) {
  const who = String(ownerName || 'The owner');

  if (action === 'added') {
    return `${ who } shared their workspaces with you.`;
  }
  if (action === 'changed' && toRole === 'collaborator') {
    return `${ who } made you a collaborator on their workspaces.`;
  }
  if (action === 'changed' && toRole === 'viewer') {
    return projectMembersBellText({ kind: 'downgraded', ownerName: who, endedCount });
  }

  return projectMembersBellText({ kind: 'removed', ownerName: who, endedCount });
}

/** Write a share-notify bell item and return the structured audit event. */
export function membersRecordNotify({
  fs, path, memberHomeDir, owner, ownerName, memberUserId, action = 'changed', fromRole = '', toRole = '', endedCount = 0, at = new Date().toISOString(),
}) {
  const kind = action === 'added'
    ? 'shared'
    : action === 'changed' && toRole === 'collaborator'
      ? 'promoted'
      : action === 'changed' && toRole === 'viewer'
        ? 'downgraded'
        : 'removed';
  const item = {
    id:         `share-${ kind }-${ owner }-${ Date.parse(at) || Date.now() }`,
    kind,
    owner:      String(owner || ''),
    ownerName:  String(ownerName || owner || ''),
    fromRole:   String(fromRole || ''),
    toRole:     String(toRole || ''),
    endedCount: Math.max(0, Number(endedCount) || 0),
    at:         String(at),
    text:       membersNotifyText({ action, ownerName, toRole, endedCount }),
  };

  if (memberHomeDir && fs && path) {
    projectMembersWriteBellItem({
      fs, path, homeDir: memberHomeDir, item,
    });
  }

  return {
    audit: {
      action:     `share-${ action }`,
      kind,
      owner:      item.owner,
      ownerName:  item.ownerName,
      member:     String(memberUserId || ''),
      fromRole:   item.fromRole,
      toRole:     item.toRole,
      endedCount: item.endedCount,
      at:         item.at,
    },
    item,
  };
}

/** Read `<homeDir>/shared-seen.json` (`{ [workspace]: isoAt }`). */
export function membersReadSeen({ fs, path, homeDir }) {
  if (!fs || !path || !homeDir) {
    return {};
  }
  const held = membersReadJson(fs, path.join(homeDir, MEMBERS_SEEN_FILE), {});

  return held && typeof held === 'object' && !Array.isArray(held) ? held : {};
}

/** Record that the caller has seen shared workspace `workspace`, clearing its unseen pulse. */
export function membersMarkSeen({
  fs, path, homeDir, workspace, at = new Date().toISOString(),
}) {
  const ws = String(workspace || '').trim();

  if (!fs || !path || !homeDir || !ws) {
    return { workspace: ws, seenAt: String(at) };
  }
  const file = path.join(homeDir, MEMBERS_SEEN_FILE);
  const next = { ...membersReadSeen({ fs, path, homeDir }), [ws]: String(at) };

  membersWriteJson(fs, path, file, next);

  return { workspace: ws, seenAt: String(at) };
}

/** Read `<homeDir>/share-bell.json` and return `{ items, unreadCount }`. */
export function membersReadBell({ fs, path, homeDir }) {
  if (!fs || !path || !homeDir) {
    return { items: [], unreadCount: 0 };
  }
  const raw = membersReadJson(fs, path.join(homeDir, PROJECT_MEMBERS_BELL_FILE), []);
  const items = Array.isArray(raw) ? raw : [];
  const unreadCount = items.filter((i) => i && !i.readAt).length;

  return { items, unreadCount };
}

/** Mark share bell items read (`ids` empty marks all unread items). */
export function membersMarkBellRead({
  fs, path, homeDir, ids = [], at = new Date().toISOString(),
}) {
  if (!fs || !path || !homeDir) {
    return { items: [], unreadCount: 0 };
  }
  const file = path.join(homeDir, PROJECT_MEMBERS_BELL_FILE);
  const { items } = membersReadBell({ fs, path, homeDir });
  const target = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s || '')).filter(Boolean));
  const next = items.map((item) => {
    if (!item || item.readAt) {
      return item;
    }
    if (!target.size || target.has(String(item.id || ''))) {
      return { ...item, readAt: String(at) };
    }

    return item;
  });

  membersWriteJson(fs, path, file, next);

  return { items: next, unreadCount: next.filter((i) => i && !i.readAt).length };
}

/**
 * Read `<homeDir>/ended-by-share.json` (`{ [convId]: { kind, owner, ownerName, workspace, title, cli, at, closedAt } }`),
 * without the conversations in the workspaces of somebody `userId` is a collaborator of again: those are theirs to go on with.
 */
export function membersReadEnded({
  fs, path, homeDir, userId = '', memberships = null,
}) {
  if (!fs || !path || !homeDir) {
    return {};
  }
  const held = membersReadJson(fs, path.join(homeDir, PROJECT_MEMBERS_ENDED_FILE), {});
  const sharedAgain = (meta) => {
    const entry = memberships?.byOwner?.get(meta?.owner);

    return !!entry && entry.ownerState !== 'removed' && entry.collaborators.includes(userId);
  };

  return held && typeof held === 'object' && !Array.isArray(held) ? Object.fromEntries(Object.entries(held).filter(([, meta]) => !sharedAgain(meta))) : {};
}

/**
 * Put conversation `id` of those away: whether it is one. Marked and not taken out, since dev-api's own document lists it
 * for hours yet, where it would be one of theirs like any other. The transcript stays.
 */
export function membersCloseEnded({
  fs, path, homeDir, id, at = new Date().toISOString(),
}) {
  const held = membersReadEnded({ fs, path, homeDir });

  if (!Object.hasOwn(held, id)) {
    return false;
  }
  membersWriteJson(fs, path, path.join(homeDir, PROJECT_MEMBERS_ENDED_FILE), { ...held, [id]: { ...held[id], closedAt: at } });

  return true;
}
