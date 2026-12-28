// What a workspace on this cluster is, decided once. Every workspace is an AppInstance labeled `dev.rancher.io/workspace`,
// in namespace `dev-<its name>`, on the cluster its `dev.rancher.io/cluster` label names. Others have part of that shape:
// a preview carries the label and is not one, and the shared rancher-master tool is even in `dev-rancher-master`, on
// another cluster, where the NetworkPolicy loop kept trying to write.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `workspaceClass` or `WORKSPACE_CLASS_`.

/** The label every workspace's AppInstance carries, its name as the value. */
export const WORKSPACE_CLASS_LABEL = 'dev.rancher.io/workspace';
/** A workspace's preview: labeled as a workspace of its own name, but a Rancher UI build in front of another cluster. */
export const WORKSPACE_CLASS_PREVIEW_APP = 'dashboard-preview';

/** Whether an AppInstance is a workspace whose namespace is on this cluster (no cluster label is this one). */
export function workspaceClassHere(inst) {
  const labels = inst?.metadata?.labels || {};

  return !!labels[WORKSPACE_CLASS_LABEL] && inst.spec?.app !== WORKSPACE_CLASS_PREVIEW_APP &&
    inst.spec?.namespace === `dev-${ inst.metadata.name }` && (labels['dev.rancher.io/cluster'] || 'local') === 'local';
}
