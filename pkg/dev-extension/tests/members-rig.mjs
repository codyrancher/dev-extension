// server.mjs's part that keeps workspaces' namespaces right for their people, sliced out: from its state to the
// minute's sync, over an apiserver and what else it reads (dev-api-workspace-project and dev-api-agent-commands).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleProjectMade } from '../dev-api/access-people.mjs';
import { agentsListingApply, agentsListingEmpty, agentsListingInWorkspaces, AGENTS_LISTING_FLOOR_MS } from '../dev-api/agents-listing.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { personPodNamespace } from '../dev-api/person-pod.mjs';
import {
  projectMembersExecPlace, projectMembersLoadAll, projectMembersPlace, projectMembersRolesTake,
} from '../dev-api/project-members.mjs';

export const SERVER = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');
export const INSTANCES = '/fake/instances';

export const owned = (name, owner, more = {}) => ({
  metadata: { name, labels: { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': owner }, ...more }, spec: { app: 'lte-workspace', namespace: `dev-${ name }` },
});
export const toolOf = (name, kind) => ({ metadata: { name: `dev-${ name }-${ kind }`, labels: { 'dev.rancher.io/tool': kind, 'dev.rancher.io/tool-of': name } } });
export const person = (userId, more = {}) => ({ userId, owner: `local---${ userId }`, state: 'active', projectId: '', ...more });

const NAMES = ['projectMembersState', 'projectMembersPlaceNew', 'projectMembersProjectMade', 'projectMembersSyncFresh', 'projectMembersSyncRun'];

/** The part over `c` (`k8s`, `records`, `instances`, `spaces`, `isAdmin`, and `said` for what it logs), with `more` in its scope. */
export function membersParts(c, more = {}) {
  const start = SERVER.indexOf('const projectMembersState = {');
  const source = SERVER.slice(start, SERVER.indexOf('\n});\n', SERVER.indexOf('const projectMembersSyncRun = ')) + 4);
  const free = {
    singleFlight,
    fs,
    path,
    k8s:                           (...a) => c.k8s(...a),
    people:                        { people: async({ removed = false } = {}) => c.records.filter((r) => removed || r.state !== 'removed'), run: (who, fn) => c.run(who, fn) },
    INSTANCES,
    LABEL_WORKSPACE:               'dev.rancher.io/workspace',
    // eslint-disable-next-line no-new-func
    TOOL_EXEC_CONTAINERS:          new Function(`return ${ /const TOOL_EXEC_CONTAINERS = (\{.*?\});/.exec(SERVER)[1] };`)(),
    installationNamed:             async(name) => c.instances.find((i) => i.metadata.name === name) || null,
    meUsers:                       { get: async() => [] },
    meNameOf:                      async(uid) => uid,
    userIsAdmin:                   (uid) => c.isAdmin(uid),
    accessPeopleOwnerDisplayNames: () => new Map(),
    projectMembersLoadAll,
    projectMembersPlace,
    projectMembersExecPlace,
    projectMembersRolesTake,
    accessPeopleProjectMade,
    projectMembersSync:            async() => ({ revocations: [] }),
    kubeList:                      () => ({ items: [...c.spaces.values()].filter((ns) => ns.metadata.labels?.['dev.rancher.io/workspace']) }),
    toolNamespacesNow:             async() => [...c.spaces.values()].filter((ns) => ns.metadata.labels?.['dev.rancher.io/tool']),
    hubPublish:                    () => {},
    console:                       { log: (line) => c.said(line.replace('[dev-api] project-members: ', '')), error: () => {} },
    ...more,
  };

  return new Function(...Object.keys(free), `${ source }\nreturn { ${ NAMES.join(', ') } };`)(...Object.values(free)); // eslint-disable-line no-new-func
}

/** server.mjs's functions `names`, each as it stands there. */
export const sliced = (...names) => names.map((name) => {
  const start = SERVER.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  return SERVER.slice(start, SERVER.indexOf('\n}\n', start) + 2);
}).join('\n');

/**
 * What runs in people's agent pods, for membersParts' `more`: each pod's list as dev-api keeps it, made of agents-api's
 * answers by agents-listing.mjs, and server.mjs's own ending of a conversation, which goes from the list as it is read
 * again. `hear(owner, ids)` is a read of a pod's list, '' the original agent's, whose rows are `owners`' by id. `ended`
 * has what was ended, as `[who asked, id]`, nobody being Workbench itself; `refuse(id)` is agents-api not ending one.
 */
export function agentPods({ owners = {} } = {}) {
  const it = {
    agentsHeldPods: new Map(), agentsHeld: agentsListingEmpty(), agentsHeldReadAt: 0, personPodRunning: new Map(), AGENTS_LISTING_FLOOR_MS, ended: [], owners, refuse: () => false,
    personPodNamespace, agentsListingInWorkspaces, who: '',
  };
  let rev = 0;

  it.hear = (owner, ids) => {
    const { held } = agentsListingApply(agentsListingEmpty(), {
      ok: true, rev: rev += 1, full: true, conversations: ids.map((id) => ({ id, rev, state: 'idle' })),
    });

    if (owner) {
      it.agentsHeldPods.set(owner, { namespace: `dev-u-${ owner.slice('local---'.length) }`, held, readAt: Date.now() });
    } else {
      Object.assign(it, { agentsHeld: held, agentsHeldReadAt: Date.now() });
    }
  };
  it.runs = (owner) => [...(owner ? it.agentsHeldPods.get(owner).held : it.agentsHeld).conversations.keys()];
  Object.assign(it, {
    conversationDoc:        async() => ({ items: Object.fromEntries(Object.entries(it.owners).map(([id, owner]) => [id, { owner }])) }),
    conversationUnwait:     async() => {},
    conversationsRing:      () => {},
    conversationsListFresh: async() => {},
    failure:                (status, message) => Object.assign(new Error(message), { status }),
    agentsApiWrite:         async(route, { id }) => {
      if (it.refuse(id)) {
        throw Object.assign(new Error('agents-api answered 500'), { status: 502 });
      }
      it.ended.push([it.who, id]);

      return { ok: route === '/conversations/end' };
    },
    listingTick: async({ pod }) => it.hear(pod, it.runs(pod).filter((id) => !it.ended.some(([, one]) => one === id))),
    run:         (person, fn) => {
      it.who = person?.owner || 'nobody';

      return fn();
    },
  });
  // eslint-disable-next-line no-new-func
  Object.assign(it, new Function('it', `with (it) { ${ sliced('agentsListHeard', 'listingPodOf', 'agentPodNamespaceOf', 'personPodDown', 'endHeldConversation', 'conversationEnd') }
    return { agentsListHeard, listingPodOf, personPodDown, conversationEnd }; }`)(it));

  return it;
}
