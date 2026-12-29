// Who paused a workspace that is not theirs, and why: an administrator gives a reason (F18.6), and the workspace's
// page has it beside Start it. It is on the workspace's own Deployment, written by the very write that stops it, so
// it is there exactly while that pause lasts: the next start, and a pause by anybody else, take it away.
//
// Shared by the page and dev-api, and inlined into server.mjs, so every top-level name starts with `workspacePaused`.

const WORKSPACE_PAUSED_BY_ANNOTATION = 'dev.rancher.io/paused-by';

/** The Deployment's metadata with `who` (`{ by, reason }`) in it, or with nobody: for a merge patch, which null takes out. */
export function workspacePausedMark(who) {
  return { annotations: { [WORKSPACE_PAUSED_BY_ANNOTATION]: who?.reason ? JSON.stringify({ by: String(who.by || ''), reason: String(who.reason) }) : null } };
}

/** `{ by, reason }` of a paused workspace's Deployment, or null: it runs, or its owner paused it. */
export function workspacePausedBy(deployment) {
  const mark = deployment?.metadata?.annotations?.[WORKSPACE_PAUSED_BY_ANNOTATION];

  if (!mark || deployment.spec?.replicas > 0) {
    return null;
  }
  try {
    const { by, reason } = JSON.parse(mark);

    return reason ? { by: String(by || ''), reason: String(reason) } : null;
  } catch {
    return null;
  }
}

/** What its owner is told of it. The reason ends it, as they typed it, with no period after the quote. */
export function workspacePausedWords({ by, reason }) {
  return `${ by || 'An administrator' } paused it: “${ reason }”`;
}
