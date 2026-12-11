// Whose a named object is, for the guard (multi-user phase 1, step P1.1; designs/multi-user/phase1-plan.md, section 2).
//
// A route that names an object passes for the object's owner. In phase 1 every such object is owned through a
// workspace, and a workspace's owner is its Installation's `dev.rancher.io/owner` label, the one record of who made
// it, so most of this is "which workspace is this":
//   - `ws`: the workspace itself;
//   - `conv`: since multi-user phase 2 (2.6), conversationOwner(row): the row's stamped `owner`; else a workspace's
//     conversation (`p-<ws>[_<location>]-<n>`) is the workspace's, and a drawer conversation (`agent-<n>`) is the
//     person the agent pod acts for (before Finish, the legacy record's), so a drawer conversation is nobody's only
//     when the agent pod is;
//   - `tool`: `<ws>/<kind>` is the workspace's;
//   - `share`: a built site under a workspace's tree is the workspace's;
//   - `media`: a workspace's artifacts are the workspace's, and a set kept after its workspace was deleted has no
//     owner left to name, so it is nobody's;
//   - `prefs`: a person's preferences are named by their owner, so the name is the owner;
//   - `auto`: a person's automation, named by its owner as preferences are (phase 2, `/automations/<owner>/<name>`).
//
// `exists` says whether the object (for a workspace's objects, the workspace) is there; the guard answers an absent
// object and somebody else's the same, so it is never told apart in an answer, only counted. Except to an
// administrator, who passes on an absent object as on an unowned one (the spec's "Owner checks") and so can tell
// absent from somebody else's: not a criterion (S4 names a non-administrator; decided 2026-12-09), since it shows
// nothing an administrator cannot list as a cluster administrator.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `objectOwner` or
// `OBJECT_OWNER_`. The Installation read is handed in: the informer's copy, or the apiserver when the copy cannot say.
import { conversationProject, isDrawerConversationId } from '../conversation-id.mjs';

/** The object kinds a route can name, and how a refusal says each. */
export const OBJECT_OWNER_KINDS = {
  ws:    'workspace',
  conv:  'conversation',
  tool:  'tool',
  prefs: 'preferences',
  auto:  'automation',
  share: 'share',
  media: 'media',
};

/** The workspace an object of `kind` belongs to, from the route's capture groups `a` and `b`; '' for none. */
export function objectOwnerWorkspace(kind, a, b) {
  switch (kind) {
  case 'ws':
  case 'tool':
  case 'share':
    return String(a || '');
  case 'conv':
    return isDrawerConversationId(String(a || '')) ? '' : conversationProject(String(a || ''));
  case 'media':
    // `set/` is a kept set: the workspace it came from is gone, and a workspace made since under the same name is
    // somebody else's, so the set is never taken to be that one's.
    return a ? '' : String(b || '');
  default:
    return '';
  }
}

/**
 * `of(kind, a, b, caller)`: `{ kind, workspace, exists, owner }` for the object a route names. `instance(name)`
 * answers the Installation, or null when there is none; a read that fails counts as none. `row(id, caller)` answers a
 * conversation's row as the caller names it (its stamped `owner`; since phase 3 in the caller's own pod), and `agent()`
 * the owner the agent pod acts for, for an unstamped drawer conversation.
 */
export function objectOwnerFor({ instance, row = () => null, agent = () => '' }) {
  return async function of(kind, a, b, caller = null) {
    if (kind === 'prefs' || kind === 'auto') {
      return {
        kind, workspace: '', exists: true, owner: String(a || ''),
      };
    }
    const workspace = objectOwnerWorkspace(kind, a, b);
    const stamped = kind === 'conv' ? String((await Promise.resolve(row(String(a || ''), caller)).catch(() => null))?.owner || '') : '';

    if (stamped) {
      // Stamped at conversationCreate, which refuses a workspace the caller does not own, so it is the workspace's
      // owner too; a deleted workspace's conversation stays its person's.
      return {
        kind, workspace, exists: true, owner: stamped,
      };
    }
    if (!workspace) {
      // A drawer conversation exists for all the guard can tell, and is the agent pod's person's; a kept set may or
      // may not exist, and is nobody's either way.
      const drawer = kind === 'conv' && isDrawerConversationId(String(a || ''));

      return {
        kind, workspace: '', exists: drawer, owner: drawer ? String(await Promise.resolve(agent()).catch(() => '') || '') : '',
      };
    }
    const found = await Promise.resolve(instance(workspace)).catch(() => null);

    return {
      kind, workspace, exists: !!found, owner: String(found?.metadata?.labels?.['dev.rancher.io/owner'] || ''),
    };
  };
}
