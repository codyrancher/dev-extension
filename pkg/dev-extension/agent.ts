// The agent pod: one claude in the cluster, reachable from every page.
//
// Not one agent per extension. The extension pods already have one each, pointed at one tree
// and knowing about one extension. This is the other thing you want when something is wrong -
// somebody who can see all of them at once, ask the cluster a question, and read the Studio's
// own API document - and it has to be reachable from wherever you noticed, which is usually a
// Rancher page that has nothing to do with the Studio.
//
// It is made the way the service is made: a ConfigMap holding the pod's source, a Deployment
// running stock node over it, and both fingerprinted so a cluster running last month's copy is
// replaced rather than left alone. The one thing served is the pod's state service on 8111
// (seed/agent/state-api.mjs), agents-api, which dev-api reaches through the `agents-api` Service
// made here - and which since step A5b holds the conversations' terminals too, which were the exec
// subresource opened from the page: a page's terminal is dev-api's `/conversations/{id}/terminal`
// (conversationTerminalUrl in conversations.ts).
//
// Its terminal is PodTerminal, and its panes are shell.sh, tmux and a claude loop - the same
// scripts Extension Studio's dev-server pods run, carried here in seed/ for this pod.
import {
  AGENT_NS, AGENT_ACCOUNT, AGENT_IMAGE, AGENT_OBJECT, AGENT_CONTAINER,
  namespaceBody, serviceAccountBody, clusterRoleBindingBody, AGENT_ROLE_BINDING, ensureAgentCredentialPolicy,
} from './pod';
import { CHANNEL } from './channel';
import { podStateText } from './pod-state';
import { agentPodName, readAgentPod } from './agent-now';
import { NODE_AGENT, NODE_ROOT, NODE_WORKSPACES } from './node-folders.mjs';
// What each conversation is doing, as dev-api's document says. agents-api works it out with the
// one copy of the rules (agent-activity.mjs); nothing in the browser runs them any more. And how a
// conversation is changed, which is dev-api's since step A4b: see `conversationApi` there.
import {
  conversationStatesById, conversationClisIn, conversationsHeard, heardConversations, conversationApi, conversationPath, createConversation,
} from './conversations';
// What an id is made of, and how to take one apart. Every shape question about an id is asked
// there rather than spelled as a regex here, because the same question is asked in four other
// places and they have to agree. See conversation-id.mjs.
import {
  isDrawerConversationId, isProjectConversationId, conversationOrdinal, conversationProject,
} from './conversation-id.mjs';
import type { InstallStep } from './ensure';
import { VERSION_ANNOTATION, contentVersion, ensureCurrent } from './ensure';
import { AGENT_FILES } from './seed.generated';
// What a fork is called, the one copy the workspace pages and dev-api use too. The copy itself is
// agents-api's since step A4b; see pane-fork.mjs for the order its three steps have to happen in.
import { forkTitle } from './pane-fork.mjs';
import { holdForkStart } from './start-holds.mjs';
import { MCP_GUIDANCE, mcpSeedFiles, withMcpBoot } from './agent-mcp';
import {
  OUR_VERSION, VERSION_LABEL, clusterBase, devFetch, installPinned, laterThan, nodeRoom, pinnedHere,
} from './api';
import { agentLimitRange, agentPodStuck, agentRequestNext } from './service-requests.mjs';
// One name, from the module that owns the Secret; credential.ts imports nothing from here, so
// this is not a cycle.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export { AGENT_OBJECT, AGENT_CONTAINER };

/*
 * Where the node keeps this pod's conversations and its claude login between restarts: NODE_AGENT
 * (node-folders.mjs), under the directory this cluster uses.
 *
 * Beside the extension trees rather than inside one, and named for what it is: an extension's
 * directory is claimed by that extension's name, and the agent is not an extension.
 */

/** Where those conversations live inside the pod. Mirrors hostCachePath's role for /app. */
const AGENT_WORKSPACE = '/workspace';

/*
 * The directory every extension's tree is already a child of, on the node: NODE_ROOT.
 *
 * `hostCachePath` puts an extension's `/app` at `<NODE_ROOT>/<name>-extension`, and this pod's own
 * `/workspace` is `.../agent` beside them - so the trees are not somewhere that has to be reached,
 * they are one directory up. Mounting the parent is the whole of it.
 */

/**
 * The node's workspaces, and where they appear here.
 *
 * A workspace (dev-extension's: a checkout of a product, its browser and its dev server) keeps
 * its tree on the node, and its own pod mounts it at this same path - `/workspaces/<name>` on
 * both sides. That sameness is the point: a conversation about a workspace runs *here*, in this
 * one pod with the one login, while every command it runs is forwarded into that workspace's
 * pod. Both halves then say the same thing about where a file is, so a skill that names a path
 * is right whichever half reads it.
 *
 * The parent rather than one mount per workspace, for the reason the extensions mount gives:
 * a workspace made after this pod started is simply there.
 */
const WORKSPACES_HOST_ROOT = NODE_WORKSPACES;

const WORKSPACES_MOUNT = '/workspaces';

/**
 * Where those trees appear in this pod.
 *
 * Under `/workspace` rather than at the root, because `/workspace` is the durable half of this
 * pod and this is the same node storage the rest of it is on - putting it anywhere else would
 * suggest it is something different. A pane's own directory is `/workspace/conversations`, so
 * an extension's source is one `cd` from where the agent already is.
 *
 * `<mount>/agent` is this pod's own `/workspace`, seen from outside. That is not a loop and it
 * does not recurse: the nesting exists only inside this container, so the host directory it
 * resolves to has no `extensions` of its own.
 */
const AGENT_EXT_MOUNT = `${ AGENT_WORKSPACE }/extensions`;

/**
 * The source this pod runs, taken out of the bundle it travels in - plus what the extension
 * adds to it.
 *
 * The seed itself is generated from another repository and says not to edit it, so the MCP
 * servers are added here instead: two files of their own, a line spliced into boot, and a
 * section appended to what the agent is told. See agent-mcp.ts.
 */
export function agentSourceFiles(): Record<string, string> {
  const files: Record<string, string> = { ...AGENT_FILES, ...mcpSeedFiles() };

  files['boot.sh'] = withMcpBoot(files['boot.sh'] || '');
  // A person's own pod (multi-user phase 3) starts the same refresher, so its servers follow its own person's keys.
  if (files['person-boot.sh']) {
    files['person-boot.sh'] = withMcpBoot(files['person-boot.sh']);
  }
  // Appended rather than replaced: the file is the agent's, and this is one more thing in it.
  if (files['session-claude.md'] && !files['session-claude.md'].includes('## Figma')) {
    files['session-claude.md'] += MCP_GUIDANCE;
  }

  return files;
}

/**
 * A fingerprint of that source, for the same reason the service has one.
 *
 * A pod created once and then left alone keeps whatever source it was first given for ever, and
 * nothing reports the mismatch. It goes on the ConfigMap and on the Deployment (which is what
 * ensureCurrent compares); the pod template carries agentBootVersion instead, so that only a
 * change to what boot runs once rolls the pod.
 */
export function agentSourceVersion(): string {
  const files = agentSourceFiles();

  return contentVersion(Object.keys(files).sort().flatMap((key) => [key, files[key]]));
}

/**
 * The part of that source a running pod cannot pick up: what boot.sh runs once. Everything
 * else in /seed is read again on every pane start (shell.sh and what it calls), and the
 * ConfigMap volume it is mounted from updates in place, so a changed script reaches the next
 * pane without a restart. Rolling the pod for those ended every conversation in it on every
 * publish. This goes on the pod template instead, so only a change to the boot itself rolls it.
 * terminal-tools.sh is not part of it: boot.sh starts it, but shell.sh runs it again on every
 * pane start, so a running pod takes a new one at its next pane (2026-12-07, lap 6's install fix).
 */
export function agentBootVersion(): string {
  const files = agentSourceFiles();
  const boot = ['boot.sh', 'tmux.conf'].filter((key) => key in files);

  return contentVersion(boot.flatMap((key) => [key, files[key]]));
}

export function agentConfigMapBody(): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace:   AGENT_NS,
      name:        AGENT_OBJECT,
      // The release that wrote it, so an older tab leaves a newer seed alone (ensure.ts, replaceIfStale).
      labels:      { app: AGENT_OBJECT, [VERSION_LABEL]: OUR_VERSION },
      annotations: { [VERSION_ANNOTATION]: agentSourceVersion() },
    },
    data: agentSourceFiles(),
  };
}

/**
 * The Deployment, with its own shape in its fingerprint.
 *
 * The fingerprint used to be the seed's hash alone, and the seed is a set of scripts - so a
 * change to *this* function changed nothing that `replaceIfStale` compares, and the running
 * Deployment kept whatever spec it was created with for ever. That is not hypothetical: a
 * `/workspaces` mount asking for Bidirectional propagation got into the live Deployment, the
 * node cannot give that (`/var/lib/rancher` is not a shared mount), and every container
 * creation failed with CreateContainerError - so the pod was gone, every conversation with it,
 * and reinstalling the extension changed nothing because the fingerprint still matched.
 *
 * So the spec is hashed into the annotation as well. Editing the mounts, the account, the
 * image or the strategy now reaches a cluster that already has this object, which is what the
 * reconcile was for.
 */
export function agentDeploymentBody(): Record<string, unknown> {
  const body = deploymentSpec();

  (body.metadata as Json).annotations = { [VERSION_ANNOTATION]: contentVersion([agentSourceVersion(), JSON.stringify(body.spec)]) };

  return body;
}

function deploymentSpec(): Record<string, unknown> {
  return {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   {
      namespace: AGENT_NS,
      name:      AGENT_OBJECT,
      // The Deployment's own metadata, never the pod template's: a label there would roll the pod,
      // and every conversation with it, on every release.
      labels:    { app: AGENT_OBJECT, [VERSION_LABEL]: OUR_VERSION },
    },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: AGENT_OBJECT } },
      // Recreate, like an extension's and for the same reason: /workspace is a hostPath, and two
      // pods would be two tmux servers writing one set of conversation directories.
      strategy: { type: 'Recreate' },
      template: {
        metadata: {
          labels:      { app: AGENT_OBJECT },
          annotations: { [VERSION_ANNOTATION]: agentBootVersion() },
        },
        spec: {
          // The same account every pod here runs as, and here it is used rather than declared:
          // kubectl in a pane reads its token, and being able to answer a question about the
          // cluster is most of what this pod is for. See AGENT_ACCOUNT for what that grants, and
          // agent-overlay.ts for why the way in is offered to admins only.
          serviceAccountName: AGENT_ACCOUNT,
          containers:         [{
            name:    AGENT_CONTAINER,
            image:   AGENT_IMAGE,
            command: ['/bin/sh', '/seed/boot.sh'],
            // Privileged for FUSE: a workspace on a downstream cluster is mounted here over sshfs
            // (mount-downstream.sh) so a pane sees its files, and opening /dev/fuse is refused to
            // a container the device cgroup has not been opened for - which, short of a device
            // plugin, means privileged. This pod is already cluster-admin, so it is a node-level
            // rather than a new-authority escalation. Local-only installs never mount anything.
            securityContext: { privileged: true },
            env:     [
              // Rancher's address from inside the cluster, which is the node's: this cluster is
              // k3s inside the Rancher container. Declared before RANCHER_URL because Kubernetes
              // expands $(VAR) only against variables already listed.
              { name: 'NODE_IP', valueFrom: { fieldRef: { fieldPath: 'status.hostIP' } } },
              { name: 'RANCHER_URL', value: 'https://$(NODE_IP)' },
              // Where Extension Studio's API answered. Studio was removed on 2026-11-12 and nothing
              // reads this; it stays because a change to the pod spec rolls the agent pod and ends
              // every conversation in it, so it goes with the next change the spec has to have.
              { name: 'EXTENSION_STUDIO_API', value: 'http://extension-studio-api:8006' },
            ],
            volumeMounts: [
              { name: 'seed', mountPath: '/seed' },
              { name: 'workspace', mountPath: AGENT_WORKSPACE },
              // After the workspace mount, and nested inside it, which kubelet handles by
              // mounting in path order. Writable rather than read-only: this pod could already
              // write into any of those trees through the exec subresource, so read-only would
              // buy no safety and cost the one thing that makes this worth having - editing a
              // file with an editor instead of a shell command. What keeps two agents out of
              // one tree is the rule in the CLAUDE.md, not the mount.
              { name: 'extensions', mountPath: AGENT_EXT_MOUNT },
              // Not nested in the workspace mount: these are another product's trees, and a
              // conversation's own directory has nothing to do with them.
              { name: 'workspaces', mountPath: WORKSPACES_MOUNT },
              // The durable Rancher token mount-downstream.sh execs and mounts downstream
              // workspaces with. Optional: a Rancher with no downstream workspaces never makes
              // this Secret, and the pod comes up local-only without it.
              { name: 'downstream-exec', mountPath: '/var/run/downstream-exec', readOnly: true },
            ],
            // No probes, and no port declared: the state service on 8111 is started by an exec
            // rather than by the pod, and the agents-api Service targets it by number. A pod with
            // neither is Ready as soon as it is Running, which for this one is the truth.
          }],
          volumes: [
            { name: 'seed', configMap: { name: AGENT_OBJECT } },
            { name: 'workspace', hostPath: { path: NODE_AGENT, type: 'DirectoryOrCreate' } },
            // The parent rather than one entry per extension, so an extension created after this
            // pod started is simply there. A per-extension mount would mean editing this
            // Deployment - and restarting this pod, and ending every conversation in it - every
            // time somebody made one.
            { name: 'extensions', hostPath: { path: NODE_ROOT, type: 'DirectoryOrCreate' } },
            { name: 'workspaces', hostPath: { path: WORKSPACES_HOST_ROOT, type: 'DirectoryOrCreate' } },
            { name: 'downstream-exec', secret: { secretName: 'downstream-exec', optional: true } },
          ],
        },
      },
    },
  };
}

/**
 * What the pod needs to exist first, made here when this extension is the first to arrive.
 *
 * These are the agents' own now. Extension Studio makes a namespace and an account of its own
 * name for its own pods; nothing is shared between them any more, and an object that is already
 * there is still treated as ours to keep current.
 */
export function sharedSteps(): InstallStep[] {
  return [
    {
      id:          'namespace',
      label:       `Namespace ${ AGENT_NS }`,
      description: 'Holds the agent pod and nothing else: the conversations, their panes and the credential they read.',
      type:        'namespaces',
      uiType:      'namespace',
      name:        AGENT_NS,
      body:        namespaceBody,
    },
    {
      id:          'serviceaccount',
      label:       `ServiceAccount ${ AGENT_ACCOUNT }`,
      description: 'The identity the agent pod runs as.',
      type:        'serviceaccounts',
      uiType:      'serviceaccount',
      namespace:   AGENT_NS,
      name:        AGENT_ACCOUNT,
      body:        serviceAccountBody,
    },
    {
      id:          'clusterrolebinding',
      label:       `ClusterRoleBinding ${ AGENT_ROLE_BINDING }`,
      description: 'Grants that identity cluster-admin, without which a pane gets 403 to every question about the cluster.',
      type:        'rbac.authorization.k8s.io.clusterrolebindings',
      uiType:      'rbac.authorization.k8s.io.clusterrolebinding',
      name:        AGENT_ROLE_BINDING,
      body:        clusterRoleBindingBody,
    },
  ];
}

/** The Service dev-api reaches the agent pod's state service through. See dev-api/agents-api.mjs. */
export const AGENTS_API_SERVICE = 'agents-api';
/** The port state-api.sh starts it on, which the pod's template does not declare: see agentsApiServiceBody. */
export const AGENTS_API_PORT = 8111;

/**
 * agents-api: the agent pod's state service, by name, for dev-api.
 *
 * A Service rather than the pod's IP, because the pod is replaced and its name and address go with
 * it. The port is targeted by number and not declared on the container: declaring it would change
 * the Deployment's spec, which would roll the pod and end every conversation in it. Selected by
 * the same label the Deployment's pods carry, so it follows whichever pod is running.
 */
export function agentsApiServiceBody(): Record<string, unknown> {
  const spec = {
    type:     'ClusterIP',
    selector: { app: AGENT_OBJECT },
    ports:    [{
      name: 'http', protocol: 'TCP', port: AGENTS_API_PORT, targetPort: AGENTS_API_PORT,
    }],
  };

  return {
    apiVersion: 'v1',
    kind:       'Service',
    metadata:   {
      namespace:   AGENT_NS,
      name:        AGENTS_API_SERVICE,
      labels:      { app: AGENT_OBJECT },
      annotations: { [VERSION_ANNOTATION]: contentVersion([JSON.stringify(spec)]) },
    },
    spec,
  };
}

/**
 * The objects, in the order they have to be made: a Deployment naming an absent ConfigMap never
 * starts. The Service last, so a cluster that refuses it still gets the pod's source.
 */
export function agentSteps(): InstallStep[] {
  return [
    {
      id:          'agent-source',
      label:       `ConfigMap ${ AGENT_OBJECT }`,
      description: 'What the agent pod runs, as source. There is no image, so this is the only copy of it in the cluster.',
      type:        'configmaps',
      uiType:      'configmap',
      namespace:   AGENT_NS,
      name:        AGENT_OBJECT,
      body:        agentConfigMapBody,
    },
    {
      id:          'agent-deployment',
      label:       `Deployment ${ AGENT_OBJECT }`,
      description: 'The one claude that can see every extension, which the global terminal opens into.',
      type:        'apps.deployments',
      uiType:      'apps.deployment',
      namespace:   AGENT_NS,
      name:        AGENT_OBJECT,
      body:        agentDeploymentBody,
    },
    {
      id:          'agents-api-service',
      label:       `Service ${ AGENTS_API_SERVICE }`,
      description: 'How dev-api reaches the agent pod\'s state service, which it keeps running: what each conversation is doing, over HTTP rather than exec.',
      type:        'services',
      uiType:      'service',
      namespace:   AGENT_NS,
      name:        AGENTS_API_SERVICE,
      body:        agentsApiServiceBody,
    },
  ];
}

/**
 * What the agent pod asks of the node from its next start on (overload S2), as a LimitRange in its namespace and not in
 * its Deployment: see agentRequestNext. Nothing here replaces a running pod. One that was never placed, for want of the
 * room these requests ask for, is deleted once the LimitRange asks for nothing, so the next one starts.
 */
export async function ensureAgentRequests(): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }
  if (await installPinned(`limitranges/${ AGENT_OBJECT }`)) {
    return;
  }
  const base = clusterBase('local');
  const path = `${ base }/api/v1/namespaces/${ AGENT_NS }/limitranges`;
  const [live, list] = await Promise.all([
    devFetch(`${ path }/${ AGENT_OBJECT }`).catch((e: Json) => (Number(e?.status) === 404 ? null : undefined)),
    devFetch(`${ base }/api/v1/namespaces/${ AGENT_NS }/pods?labelSelector=app%3D${ AGENT_OBJECT }`).catch(() => null),
  ]);
  const stamped = String(live?.metadata?.labels?.[VERSION_LABEL] || '');

  // Unread, or a later release's, which the pin on this one puts back (ensure.ts, replaceIfStale).
  if (live === undefined || !list || (stamped && laterThan(stamped, OUR_VERSION) && !pinnedHere())) {
    return;
  }
  const pods = (list.items || []).filter((pod: Json) => pod?.metadata?.labels?.app === AGENT_OBJECT);
  const request = agentRequestNext({ limitRange: live, pods, room: await nodeRoom(base) });
  const next = request ? agentLimitRange({
    live, namespace: AGENT_NS, name: AGENT_OBJECT, labels: { app: AGENT_OBJECT, [VERSION_LABEL]: OUR_VERSION }, request,
  }) : live;

  if (request) {
    await devFetch(live ? `${ path }/${ AGENT_OBJECT }` : path, { method: live ? 'PUT' : 'POST', body: JSON.stringify(next) });
  }
  for (const pod of pods.filter((p: Json) => agentPodStuck(p, next))) {
    await devFetch(`${ base }/api/v1/namespaces/${ AGENT_NS }/pods/${ pod.metadata.name }`, { method: 'DELETE' });
  }
}

/**
 * Make the agent pod exist, and make it the source this bundle carries.
 *
 * Called when the bundle loads, in front of a page, on behalf of somebody who may not be allowed
 * to create any of it - so it swallows what goes wrong. The overlay says so itself when there is
 * no pod to open into.
 */
let ensureAgentInFlight: Promise<void> | null = null;

export async function ensureAgent(): Promise<void> {
  // A live build never writes this: its version can outrank the release's (channel.ts).
  if (CHANNEL === 'live') {
    return;
  }

  // The agent pod Extension Studio kept was retired here first while it existed; Studio and its
  // namespace were removed on 2026-11-12, so step 21 of the data-model refactor took that lookup out.
  // Its requests first, so a pod these make or replace starts with them; without them it starts as it did.
  ensureAgentInFlight ||= ensureAgentRequests().catch(() => undefined)
    .then(() => ensureCurrent([...sharedSteps(), ...agentSteps()]))
    .then(async() => {
      await ensureAgentCredentialPolicy().catch(() => undefined);
    })
    .finally(() => {
      ensureAgentInFlight = null;
    });
  await ensureAgentInFlight;
}

/**
 * The agent's seed alone, which an update writes before the services (main.ts) while its Deployment still waits for them.
 * Writing it rolls nothing: the pod template carries only agentBootVersion, and the ConfigMap volume takes the rest in
 * place. Behind the services installer it was lost to a tab closed early, and nothing but a page writes it: on N=25
 * the visit wrote all three services by 20:12:26 and closed at 20:12:28, leaving R2's seed under R1's dev-api until
 * the next page.
 */
export function ensureAgentSource(): Promise<void> {
  if (CHANNEL === 'live') {
    return Promise.resolve();
  }

  const all = [...sharedSteps(), ...agentSteps()];

  return ensureCurrent(all.filter((step) => step.id === 'agent-source'), all.map((step) => step.label).join(', '));
}

export { agentPodName };

/**
 * The caller's running agent pod name from GET /me/agent, or null while the agent is not running.
 *
 * Since multi-user phase 3 (N=46) every person's own agent pod lives in their namespace (or the
 * adopted pod in `dev-agents`), and non-administrators cannot list pods in `dev-agents`. dev-api's
 * `/me/agent` is the one authority for everyone, administrators included, and reports `running`
 * only once agents-api answers.
 */
export async function agentPod(): Promise<string | null> {
  return readAgentPod();
}

/**
 * Where every conversation runs.
 *
 * One directory for all of them, deliberately. claude keys its history by working directory, so
 * a directory per conversation meant the resume picker in one tab could not see any of the
 * others - which is what somebody hits the moment they want to pick a conversation up in a
 * different pane, and it reads as the tabs not being the same place.
 *
 * What that costs is spelled out in claude-session.sh: sharing the directory means `--continue`
 * would resume whichever conversation was touched last by any pane, so each pane now tracks the
 * id of its own and resumes that instead.
 *
 * `sessions.sh` still keeps a directory per conversation under `sessions/`, but only for the
 * name and the title. Nothing runs there.
 */
function sharedWorkdir(): string {
  return `${ AGENT_WORKSPACE }/conversations`;
}

/**
 * What a conversation's pane is doing, as one word for the tab's status dot.
 *
 * `working` while claude is mid-turn, `input` while it is waiting on the person, `idle` when it
 * is up but between turns, `finished` when the pane is gone, and `none` when the conversation has
 * never run - which is what leaves a fresh tab without a dot.
 */
export type AgentActivity = 'working' | 'input' | 'idle' | 'finished' | 'none';

/** One conversation: the name that addresses it, and the name a person reads. */
export interface AgentSession {
  /** Names the directory, the tmux session and the exec URL. Never changes. */
  id: string;
  /** What the tab says. Renamable, and kept in the pod beside the conversation. */
  title: string;
  /** What its pane is doing, for the tab's status dot. `none` until it has run at all. */
  state?: AgentActivity;
  /**
   * Which CLI holds it: 'claude', 'agy', or '' for one that has never run.
   *
   * Reported by the pod, from the record the pane itself wrote, because nothing in the browser
   * can work it out: a tab knows what it asked for when it created a conversation, and nothing
   * at all about one created in another tab, by an agent, or before this page was loaded. The
   * chat drew claude's chrome over all of them until this existed.
   */
  cli?: string;
}

/**
 * One line of `sessions.sh list` as a conversation: `id`, `title`, and optionally the CLI.
 *
 * Three fields, tab separated, and the third is read defensively because the two callers of
 * this have to keep working against a pod whose seed is older than this browser's - a pane that
 * has not been re-materialised yet still prints two. A title cannot contain a tab (`title_of`
 * strips control characters), so a third field is the CLI or nothing; anything that is not a
 * plain lowercase word is treated as part of the title rather than guessed at.
 */
function sessionLine(line: string): { id: string; title: string; cli: string } {
  const fields = line.split('\t');
  const id = fields[0] || line;
  const last = fields.length > 2 ? fields[fields.length - 1] : '';
  const cli = /^[a-z]{2,16}$/.test(last) ? last : '';
  // An empty third field is "no CLI recorded" (a structured chat has no pane), not a tab at the end of the title.
  const title = fields.slice(1, cli || (fields.length > 2 && !last) ? -1 : undefined).join('\t');

  return { id, title: title || id, cli };
}

/**
 * The conversations the pod holds, as `sessions.sh list` prints them: the drawer's, or one
 * project's. agents-api's answer through dev-api (`/sessions`, `/project-sessions?project=`), or a
 * thrown error that says it could not be had.
 *
 * `/project-sessions` rather than `/sessions?project=`, because a service too old to know about the
 * parameter would answer the unscoped list with a 200 - one workspace asking and the whole pod
 * answering - where it can only 404 an unknown path. See the route's own comment in
 * seed/agent/state-api.mjs.
 *
 * Nothing is read by exec when dev-api cannot answer, since step A4b. `PodStateUnavailable` reaches
 * the caller, which keeps the tabs it had and says the list is not current: a list that could not
 * be read is not a list with nothing in it, and an exec beside every read was the browser reaching
 * into the agent pod behind dev-api's back.
 */
function sessionList(project = ''): Promise<string> {
  return podStateText(project ? `/project-sessions?project=${ encodeURIComponent(project) }` : '/sessions');
}

/**
 * Every conversation the pod is holding.
 *
 * Asked of the pod rather than remembered in the browser, and that is the whole design of the
 * tab strip. A conversation outlives the tab that opened it, so a second browser tab, a reload,
 * or a different person's session all have to see the same list and the same names - and the
 * only place either exists is the pod.
 *
 * It throws when the list cannot be read (sessionList), and every caller keeps what it had: the
 * panel's tabs, a dot. An empty list used to stand in for that, which drew a drawer with every
 * conversation gone while the pod was merely booting or dev-api was being replaced.
 */
export async function agentSessions(): Promise<AgentSession[]> {
  // The list and the states together: the list is which tabs exist (every conversation, opened
  // here or not), from the pod; the states are what each is doing, from dev-api's document, which
  // has an agent only for those that have run. Merged by id, with `none` for a conversation the
  // document has no agent for - and no state at all while dev-api has never answered, which the
  // panel reads as "keep the dot it had" rather than as every agent having stopped.
  const [listing, states] = await Promise.all([
    sessionList(),
    conversationStatesById().catch(() => null),
  ]);
  const clis = conversationsHeard.answer ? conversationClisIn(conversationsHeard.answer) : null;

  return listing.split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter(Boolean)
    .map((line) => {
      const session = sessionLine(line);
      const cli = session.cli || clis?.get(session.id) || '';

      return states ? { ...session, cli, state: states.get(session.id) || 'none' as AgentActivity } : (cli ? { ...session, cli } : session);
    })
    // The drawer's, which is `agent-<n>` and now also `agent_<where>-<n>` for one started from
    // somewhere in particular. The ordinal is still the last thing in either, which is what the
    // sort reads; see conversation-id.mjs.
    .filter((session) => isDrawerConversationId(session.id))
    .sort((a, b) => conversationOrdinal(a.id) - conversationOrdinal(b.id));
}

/**
 * A workspace's conversation as dev-api's document holds it: who it belongs to, and what it is doing.
 *
 * No title and no CLI, deliberately: the callers want the state. A page that needs the names asks
 * `projectSessions` for its own workspace, which is one read scoped to it.
 */
export interface PodConversation {
  id: string;
  /** The workspace the id names. Never empty - a conversation whose id names none is left out. */
  project: string;
  state: AgentActivity;
}

/**
 * What each conversation is doing, by id, for a caller outside this bundle: one project's, or every
 * conversation's when none is named.
 *
 * dev-api's document is the answer (conversationStatesById), as a plain object, which is what
 * crosses a `window` boundary without a Map's identity going with it. A conversation that has never
 * run has no entry, so a missing id is `none` and the caller reads it that way. It throws when
 * dev-api has never answered this page, rather than answering that nothing is running.
 */
export async function conversationActivity(project = ''): Promise<Record<string, AgentActivity>> {
  const states = await conversationStatesById(project);

  if (!states) {
    throw new Error('dev-api has not said what the conversations are doing.');
  }

  return Object.fromEntries(states);
}

/**
 * Every workspace conversation with what each is doing, from dev-api's document: the conversations
 * agents-api lists, with the state it worked out for each, and nothing for one that has ended.
 *
 * It throws rather than answering with an empty list, unlike `agentSessions`. An empty list is
 * the honest answer for a pod that is still booting when a panel is being drawn; it is not an
 * honest answer to "what is every workspace doing", where it would mark nine workspaces as
 * having no agent at all. A caller keeps what it had and asks again.
 */
export async function projectConversations(): Promise<PodConversation[]> {
  const states = await conversationStatesById();

  if (!states) {
    throw new Error('dev-api has not said what the conversations are doing.');
  }
  const out: PodConversation[] = [];

  for (const [id, state] of states) {
    const project = conversationProject(id) || '';

    // The drawer's own (`agent-<n>`) name no workspace and are not any workspace's business.
    if (project) {
      out.push({ id, project, state });
    }
  }

  return out;
}

/**
 * Who started a conversation.
 *
 * `agent-<n>` is the panel's own namespace - the panel is what the + button is on - but any
 * extension can reach `start` through the browser API, and a conversation some machinery made
 * then turned up in the panel as a tab nobody opened. So every conversation says who made it,
 * in a file beside it, and the panel lists its own.
 *
 * 'panel' is the default for exactly one caller: the panel, which calls this directly. Every
 * other route in is the public API, which supplies 'api' - so the way to end up in the panel is
 * to be the panel, rather than to remember to say you are not.
 */
export type SessionOrigin = 'panel' | 'api';

/**
 * Where a conversation was started from, for the id to carry.
 *
 * A path and a line is the common one - the Discuss button on a line of a diff - but a label is
 * enough for the places that are not a file ("PR #19630 review"), and a string that is already
 * a slug passes through unchanged, which is what lets this cross the browser API as one word.
 * '' is a real answer: see startAgentSession.
 */
export type ConversationOrigin = string | { path?: string; line?: number | null; label?: string };

/**
 * Every marker the pod holds, as id to who made it. A conversation with none is the panel's.
 *
 * agents-api's `/origins` through dev-api, and nothing else: since step A4b a read dev-api cannot
 * answer is not read by exec instead. It throws, and `panelSessions` with it, so the panel keeps
 * the tabs it had rather than drawing every conversation the API started as one of its own.
 */
async function sessionOrigins(): Promise<Map<string, SessionOrigin>> {
  const out = new Map<string, SessionOrigin>();

  for (const line of (await podStateText('/origins')).split('\n')) {
    const [id, by] = line.replace(/\r$/, '').split('\t');

    if (id && by) {
      out.set(id, by.trim() === 'panel' ? 'panel' : 'api');
    }
  }

  return out;
}

/**
 * The conversations the panel shows: the ones started on it.
 *
 * Not every `agent-<n>`, which is what this used to be. A run an agent definition started, or
 * anything else that came in through the browser API, lives in the same namespace and used to
 * appear here as a tab nobody had opened - and ending it from the panel ended somebody's work.
 * A conversation with no marker at all counts as the panel's: it predates the markers, and the
 * panel is where it was shown.
 */
export async function panelSessions(): Promise<AgentSession[]> {
  const [sessions, origins] = await Promise.all([agentSessions(), sessionOrigins()]);

  return sessions.filter((session) => (origins.get(session.id) || 'panel') === 'panel');
}

/**
 * Start another conversation, and let the pod choose its name.
 *
 * The name has to be allocated where the conversations are, not counted in the browser, and
 * there are two separate reasons. Two browser tabs pressing + at the same moment both see the
 * same list and would both pick the same next number. And a name whose directory still exists
 * is not free even when no tmux session is using it: `tmux new-session -A` would attach to
 * whatever is there, so + would reopen a finished conversation instead of starting one. The pod
 * answers both with a mkdir. See the `new` verb in pod/agent/sessions.sh.
 *
 * `from` is where the conversation was started - a path and a line, a label, or an already
 * slugged location - and it ends up IN the name: `agent_pr-19630-review-4`. Nothing is invented
 * when there is none, because most of these come from a + button that is about nothing in
 * particular, and those keep the short `agent-<n>` they have always had.
 *
 * One call to dev-api (POST /conversations), which has agents-api make it and mark who started it,
 * beside it in the pod: in the pod rather than in localStorage, because the question is about the
 * conversation and not about this browser.
 */
export async function startAgentSession(by: SessionOrigin = 'panel', from: ConversationOrigin = '', launch: { cli?: string; model?: string; effort?: string; mode?: string } = {}): Promise<string> {
  // The CLI goes in when it is made, with what it starts with, so Settings' defaults are that CLI's.
  const { id } = await createConversation({ from, by, ...launch });

  if (!isDrawerConversationId(id)) {
    throw new Error(`dev-api answered "${ id }", which is not one of the drawer's conversations.`);
  }

  return id;
}

/**
 * A project's conversations, and how to start, name and end one.
 *
 * The same pod, the same panes and the same shared transcript directory as the drawer's
 * conversations, namespaced by the project's name in the pod's own sessions.sh so that the
 * drawer never lists them (its list asks for no project and gets only agent-<n>). The Dev
 * extension's workspaces are the first project; the in-pod API offers the same four verbs to
 * anything that cannot import this file - see pod/service/routes.mjs, /v1/projects.
 */
export const PROJECT_NAME_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

function assertProject(project: string): string {
  if (!PROJECT_NAME_RE.test(project) || project.length > 40) {
    throw new Error(`"${ project }" is not a project name: lowercase letters, digits and hyphens.`);
  }

  return project;
}

/**
 * Whether an id is this project's.
 *
 * Asked of the parser rather than of a prefix, which was wrong in both directions once ids
 * could carry a location: `^p-foo-\d+$` does not match `p-foo_review-2`, and a prefix test
 * would have claimed project `foo-bar`'s ids for project `foo`. See conversation-id.mjs, where
 * that ambiguity is the reason the boundary is `_`.
 */
export function isProjectSession(project: string, id: string): boolean {
  return isProjectConversationId(project, id);
}

/** One project's conversations, oldest first. Throws when the list cannot be read: see sessionList. */
export async function projectSessions(project: string): Promise<AgentSession[]> {
  const name = assertProject(project);
  const [listing, answer] = await Promise.all([
    sessionList(name),
    conversationsHeard.answer ? Promise.resolve(conversationsHeard.answer) : heardConversations().catch(() => null),
  ]);
  const clis = answer ? conversationClisIn(answer, name) : null;

  return listing.split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter(Boolean)
    .map((line) => {
      const session = sessionLine(line);
      const cli = session.cli || clis?.get(session.id) || '';

      return cli ? { ...session, cli } : session;
    })
    .filter((session) => isProjectSession(name, session.id))
    .sort((a, b) => conversationOrdinal(a.id) - conversationOrdinal(b.id));
}

/**
 * Start one of a project's conversations.
 *
 * `from` is where it was started - see ConversationOrigin - and the pod puts it in the name:
 * `p-lte-pr-19630_shell-add-auth-dialog-vue-l193-2`. A caller with no location passes nothing
 * and gets `p-lte-pr-19630-2`, which is what every id looked like before. Made, named and given
 * its prompt in one call to dev-api.
 */
export async function startProjectSession(project: string, title = '', prompt = '', from: ConversationOrigin = ''): Promise<string> {
  const name = assertProject(project);
  const { id } = await createConversation({
    workspace: name, title: title.trim(), prompt: prompt.trim() ? prompt : '', from,
  });

  if (!isProjectSession(name, id)) {
    throw new Error(`dev-api answered "${ id }", which is not one of ${ name }'s conversations.`);
  }

  return id;
}

/**
 * Queue what a conversation opens with.
 *
 * A message waiting rather than keystrokes, because the thing that queues a prompt is a page and
 * the thing that runs it is a pane that may not exist yet: claude-session.sh hands what is waiting
 * to claude as its opening message the first time the session starts (see MC_QUEUE in shell.sh).
 *
 * Appended through dev-api (POST /conversations/{id}/queue), after anything already waiting, with
 * a line between. This wrote the queue file whole by exec until step A4b, which erased a message
 * dev-api had queued a moment before - an automation's, say - when the page queued its own.
 */
export async function queueSessionPrompt(id: string, prompt: string): Promise<void> {
  await conversationApi(conversationPath(id, '/queue'), { method: 'POST', body: JSON.stringify({ text: prompt }) });
}

/**
 * Give a conversation context it should have without anyone seeing it said.
 *
 * A discussion opened from a comment, some lines or a triage conclusion used to open with all of
 * it as its first message - the comment, the file and line, the curl for every route the agent
 * might need - so the chat began with a wall the person had not written, and their own question
 * came second. Now the context waits in `<sessions>/<id>.context.md` and chat-hook.mjs hands it
 * to claude with the next prompt as hook context (`additionalContext`), which claude reads and the
 * chat does not draw: the transcript records it as a `hook_additional_context` attachment. The
 * hook takes it once, so it rides on the first thing the person says and nothing after. Written
 * by agents-api, through dev-api (POST /conversations/{id}/context).
 */
export async function stageSessionContext(id: string, context: string): Promise<void> {
  await conversationApi(conversationPath(id, '/context'), { method: 'POST', body: JSON.stringify({ text: context }) });
}

/**
 * What to exec for a conversation's pane - the thing PodTerminal's `command` prop takes.
 *
 * Spelled here once rather than by every extension that places a pane: shell.sh's arguments are
 * positional and all required, and a caller that copied them would be a caller that stopped
 * matching the first time they changed. `mode` is how the pane runs - the assistant attached, a
 * plain shell, or created detached - and `agy` is the shorthand shell.sh accepts for the assistant
 * held with Antigravity instead of claude. The script takes the CLI as a sixth argument too, which
 * is how a pane restored after a pod restart comes back on the one it was opened with; see
 * seed/shell.sh.
 */
export function sessionCommand(id: string, mode: SessionMode = 'claude'): string[] {
  return ['/bin/sh', '/seed/shell.sh', id, sharedWorkdir(), `${ AGENT_WORKSPACE }/.home`, mode];
}

/** The ways a pane can be opened. See sessionCommand. */
export type SessionMode = 'claude' | 'agy' | 'shell' | 'start';

/**
 * What a conversation's pane is showing, stripped to printable text.
 *
 * Read off tmux in the pod by agents-api, through dev-api (GET /conversations/{id}/screen), as the
 * pane's own user - a tmux server is per user. `running` is false when there is no pane, in which
 * case whatever was queued for it has not run yet. It throws when dev-api cannot say.
 */
export async function sessionPane(id: string, lines = 60): Promise<{ text: string; running: boolean }> {
  const count = Math.max(4, Math.min(400, Math.floor(lines) || 60));
  const screen = await conversationApi(conversationPath(id, `/screen?lines=${ count }`), { timeoutMs: 20_000 });

  return { text: String(screen?.text || ''), running: !!screen?.running };
}

/**
 * Fork one of the drawer's conversations: a second one that opens with the first's turns behind it.
 *
 * The same three steps as a workspace's fork, against this pod's shared directory rather than a
 * checkout, and the same one call to dev-api: the id allocated, the transcript copied under a new
 * uuid and claimed, and only then the pane, on the CLI the original was held with. See
 * pane-fork.mjs, which holds the copy and the reason for the order, and forkConversation in
 * conversations.ts, which is the other caller.
 *
 * Nothing is sent into the fork. It comes up at a prompt with the history above it, which is
 * what makes it a place to take the conversation somewhere else from. One whose pane start met the hold on restarts
 * is kept for its chat to say when it starts (start-holds.mjs, UP-4).
 */
export async function forkAgentSession(source: AgentSession): Promise<string> {
  const forked = await conversationApi(conversationPath(source.id, '/fork'), {
    method:    'POST',
    body:      JSON.stringify({ title: forkTitle(source.title), cli: source.cli === 'agy' ? 'agy' : '', by: 'panel' }),
    // A transcript can be tens of megabytes, and dev-api waits for its copy.
    timeoutMs: 180_000,
  });

  holdForkStart(forked);

  return String(forked.id);
}

/**
 * Give one conversation a name.
 *
 * In the pod, for the same reason the list is read from there: a name kept in localStorage
 * would be this browser's name for it, and the person in the next tab would see the ordinal.
 */
export async function renameAgentSession(id: string, title: string): Promise<void> {
  await conversationApi(conversationPath(id), { method: 'PATCH', body: JSON.stringify({ title }) });
}

/**
 * End one conversation.
 *
 * The tmux session and the directory both, which is deliberate rather than incidental. The
 * strip is the pod's list, so a close that left either behind would be a control that does
 * nothing: the tab would come back on the next refresh, and the name would never be free again.
 * The thing that leaves conversations running is closing the panel, or the browser, or
 * reloading the page - none of which touch the pod.
 */
export async function endAgentSession(id: string): Promise<void> {
  await conversationApi(conversationPath(id), { method: 'DELETE' });
}
