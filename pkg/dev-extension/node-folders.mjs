// Where Dev keeps its files on the node, in one place: the agent pod's conversations and login, the shared
// browser's profile, each person's home, and every workspace's tree. A plain module, for the node tests and for
// what the page shows a person before it creates or removes anything (install-objects.mjs, install-removal.mjs).
//
// Two names for the first three, like the aggregated API's group (ui-aggregator-api/names.mjs): the first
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

/** The directory in use, and the three folders under it. The first one until a page has chosen. */
export let NODE_ROOT = NODE_ROOT_FIRST;
export let NODE_AGENT = `${ NODE_ROOT }/agent`;
export let NODE_BROWSER = `${ NODE_ROOT }/browser-config`;
/** Each person's home, `<id>/` under it (multi-user phase 2). The person adopted from before keeps NODE_AGENT as theirs. */
export let NODE_USERS = `${ NODE_ROOT }/users`;

/** Where dev-api and external-services-api mount NODE_USERS, as they mount the agent's and the workspaces' folders. */
export const NODE_USERS_MOUNT = '/dev-users';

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
  NODE_USERS = `${ root }/users`;
}

/** The folders Dev makes on the node, as a person is shown them before setup and before Remove. */
export function nodeFolders() {
  return [NODE_AGENT, NODE_BROWSER, NODE_USERS, NODE_WORKSPACES];
}

/**
 * The people's homes on a pod: the volume and its mount, as dev-api's Deployment has them (api.ts). dev-api finds a
 * home's node path by reading them back off its own Deployment (dev-api/person-record.mjs, personRecordMounts).
 */
export function nodeUsersOnPod() {
  return {
    volume: { name: 'users', hostPath: { path: NODE_USERS, type: 'DirectoryOrCreate' } },
    mount:  { name: 'users', mountPath: NODE_USERS_MOUNT },
  };
}

/**
 * A live pod spec with whatever it lacks of nodeUsersOnPod added, as `{ volumes, containers }` for a merge patch (which
 * replaces a list whole), or null when it lacks nothing, so its pod is rolled once for this and never again. What is
 * there already is kept as it is, even when it differs: a cluster's directory never moves (nodeRootFor).
 */
export function nodeUsersMissing(spec) {
  const [container, ...others] = Array.isArray(spec?.containers) ? spec.containers : [];

  if (!container) {
    return null;
  }
  const { volume, mount } = nodeUsersOnPod();
  const volumes = spec.volumes || [];
  const mounts = container.volumeMounts || [];
  const lacks = {
    volume: !volumes.some((v) => v?.name === volume.name),
    mount:  !mounts.some((m) => m?.name === mount.name || m?.mountPath === mount.mountPath),
  };

  if (!lacks.volume && !lacks.mount) {
    return null;
  }

  return {
    volumes:    lacks.volume ? [...volumes, volume] : volumes,
    containers: [{ ...container, volumeMounts: lacks.mount ? [...mounts, mount] : mounts }, ...others],
  };
}
