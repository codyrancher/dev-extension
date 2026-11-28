// Where Dev keeps its files on the node, in one place: the agent pod's conversations and login, the shared
// browser's profile, and every workspace's tree. A plain module, for the node tests and for what the page
// shows a person before it creates or removes anything (install-objects.mjs, install-removal.mjs).
//
// Two names for the first two, like the aggregated API's group (ui-aggregator-api/names.mjs): the first
// installations keep theirs under the old product's directory, and a new installation uses Dev's own. Which
// one a cluster uses is chosen once per page (install-names.ts) from where its agent pod already keeps its
// conversations, so a cluster that has them never moves them.
import { UI_AGG_GROUP_FIRST } from './ui-aggregator-api/names.mjs';

/** The directory the first installations used, named for the product Dev grew out of. */
export const NODE_ROOT_FIRST = '/var/lib/rancher/extension-studio';

/** The directory a new installation uses. */
export const NODE_ROOT_NEUTRAL = '/var/lib/rancher/dev-extension';

/** Every workspace's tree, one directory each: the same on every cluster. */
export const NODE_WORKSPACES = '/var/lib/rancher/dev-workspaces';

/** The directory in use, and the two folders under it. The first one until a page has chosen. */
export let NODE_ROOT = NODE_ROOT_FIRST;
export let NODE_AGENT = `${ NODE_ROOT }/agent`;
export let NODE_BROWSER = `${ NODE_ROOT }/browser-config`;

/**
 * The directory for a cluster: the parent of the folder its agent pod already mounts (`agentPath`, '' when
 * there is none), else the first one only for a cluster still on the first API group, else the new one.
 */
export function nodeRootFor({ agentPath = '', group = '' } = {}) {
  if (/^\/.+\/agent$/.test(agentPath)) {
    return agentPath.replace(/\/agent$/, '');
  }

  return group === UI_AGG_GROUP_FIRST ? NODE_ROOT_FIRST : NODE_ROOT_NEUTRAL;
}

/** Use `root` from here on. */
export function useNodeRoot(root) {
  NODE_ROOT = root;
  NODE_AGENT = `${ root }/agent`;
  NODE_BROWSER = `${ root }/browser-config`;
}

/** The three folders Dev makes on the node, as a person is shown them. */
export function nodeFolders() {
  return [NODE_AGENT, NODE_BROWSER, NODE_WORKSPACES];
}
