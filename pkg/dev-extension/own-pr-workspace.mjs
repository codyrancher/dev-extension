// Where the person's own work on their own pull request is done (2026-12-01): fixing its checks, answering its
// feedback, resolving its conflicts. Not a review workspace (`pr-<n>`), which is somebody else's pull request read
// from a detached `pr-<n>` branch: one of those made for rancher/dashboard#19996's Fix checks put the person's own PR
// under Review ("Agent review") and checked it out where a push does not reach the PR. Instead, where Dev already
// links a pull request to the person's work:
//
//   - its branch is `issue-<n>` (one Dev opened from a fix): that issue's fix workspace, which Dev links by the branch;
//   - else a developer workspace named for the branch, checked out on it (dev-api's `branch`), whose pull request Dev
//     reads from the checkout's branch (server.mjs branchPullRequestOf) and whose stages are a fix's.
//
// Pure, for tests/own-pr-workspace.test.mjs.

import { identityFromName } from './workspace-identity.mjs';

/** A workspace name from a branch: lowercase, dashes, 36 at most, with no `pr-<n>`, `issue-<n>` or `sure-<n>` part. */
export function branchWorkspaceName(branch) {
  return String(branch || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    // A part a name is read as (workspace-identity.mjs identityFromName) would make it a review, a fix or a bug.
    .replace(/(^|-)(pr|issue|sure)-(?=\d)/g, '$1$2')
    .replace(/^lte-/, '')
    .slice(0, 36)
    .replace(/-+$/, '');
}

/**
 * The workspace request for the person's work on their own pull request, from its head (`headRef`, `headRepo`, as
 * Dev's GitHub store holds them): `{ name, context, role?, branch, branchRepo }`, or null when its branch is unknown.
 */
export function ownPrPlace(detail) {
  const branch = String(detail?.headRef || '');
  const branchRepo = String(detail?.headRepo || '');
  // Read by the one name rule (workspace-identity.mjs); Dev links a fix to a branch that starts `issue-<n>`.
  const { issue } = identityFromName(branch);

  if (issue && branch.startsWith(`issue-${ issue }`)) {
    return {
      name: `issue-${ issue }`, context: { issue }, branch, branchRepo,
    };
  }
  const name = branchWorkspaceName(branch);

  return name ? {
    name, context: {}, role: 'developer', branch, branchRepo,
  } : null;
}

/**
 * The same for a pull request as Dev's GitHub store holds it (`{ detail: { meta } }`, GET /github/items/...), only
 * when it is the person's own (`me`, their GitHub login): null for somebody else's, or one not read yet.
 */
export function ownPrPlaceOf(item, me) {
  const meta = item?.detail?.meta;

  return meta && me && String(meta.author || '').toLowerCase() === String(me).toLowerCase() ? ownPrPlace(meta) : null;
}
