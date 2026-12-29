// Which Deployment and pods are a workspace itself. The workspace label alone does not say: whatever else is in its
// namespace carries it too, so that it is found with the workspace: the pods its collaborators' commands run in
// (dev-api/collab-exec.mjs), a share's or a release's build. Its App calls the Deployment after the namespace and gives
// its pods that name as `app`, which the workspace's Service finds them by.
//
// Shared by the page and dev-api, and inlined into server.mjs, so every top-level name starts with `workspaceOwn`.

/** Workspace `name`'s own Deployment among `deployments`, or null. */
export function workspaceOwnDeployment(name, deployments) {
  const own = `dev-${ name }`;

  return (deployments || []).find(({ metadata }) => metadata?.namespace === own && metadata.name === own) || null;
}

/** Workspace `name`'s own pods among `pods`: those that stay before those on their way out, the newest of each first. */
export function workspaceOwnPods(name, pods) {
  const own = `dev-${ name }`;
  const at = ({ metadata }) => String(metadata.creationTimestamp || '');

  return (pods || [])
    .filter(({ metadata }) => metadata?.namespace === own && metadata.labels?.app === own)
    .sort((a, b) => Number(!!a.metadata.deletionTimestamp) - Number(!!b.metadata.deletionTimestamp) || at(b).localeCompare(at(a)));
}

const workspaceOwnRuns = ({ metadata, status }) => status?.phase === 'Running' && !metadata.deletionTimestamp;

/** The one of them that runs, or null: what a command or a terminal goes into. */
export function workspaceOwnRunning(name, pods) {
  return workspaceOwnPods(name, pods).find(workspaceOwnRuns) || null;
}

/** The running pod that collaborator `userId`'s commands go into, or null: beside the workspace's own, with the same tree. */
export function workspaceOwnCollaborator(userId, pods) {
  return (pods || []).find((pod) => pod.metadata?.labels?.['dev.rancher.io/kind'] === 'collab-exec' && !!userId && pod.metadata.labels['dev.rancher.io/user'] === userId && workspaceOwnRuns(pod)) || null;
}
