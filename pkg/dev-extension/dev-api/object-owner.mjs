// Whose a named object is, for the guard (multi-user phase 1, step P1.1; designs/multi-user/phase1-plan.md, section 2).
//
// A route that names an object passes for the object's owner. In phase 1 every such object is owned through a
// workspace, and a workspace's owner is its Installation's `dev.rancher.io/owner` label, the one record of who made
// it, so most of this is "which workspace is this":
//   - `ws`: the workspace itself;
//   - `conv`: a workspace's conversation (`p-<ws>[_<location>]-<n>`) is the workspace's; a drawer conversation
//     (`agent-<n>`) has no owner until phase 2 gives each person their own agent pod;
//   - `tool`: `<ws>/<kind>` is the workspace's;
//   - `share`: a built site under a workspace's tree is the workspace's;
//   - `media`: a workspace's artifacts are the workspace's, and a set kept after its workspace was deleted has no
//     owner left to name, so it is nobody's;
//   - `prefs`: a person's preferences are named by their owner, so the name is the owner.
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
 * `of(kind, a, b)`: `{ kind, workspace, exists, owner }` for the object a route names. `instance(name)` answers
 * the Installation, or null when there is none; a read that fails counts as none.
 */
export function objectOwnerFor({ instance }) {
  return async function of(kind, a, b) {
    if (kind === 'prefs') {
      return {
        kind, workspace: '', exists: true, owner: String(a || ''),
      };
    }
    const workspace = objectOwnerWorkspace(kind, a, b);

    if (!workspace) {
      // A drawer conversation exists for all the guard can tell; a kept set may or may not, and is nobody's either way.
      return {
        kind, workspace: '', exists: kind === 'conv' && isDrawerConversationId(String(a || '')), owner: '',
      };
    }
    const found = await Promise.resolve(instance(workspace)).catch(() => null);

    return {
      kind, workspace, exists: !!found, owner: String(found?.metadata?.labels?.['dev.rancher.io/owner'] || ''),
    };
  };
}
