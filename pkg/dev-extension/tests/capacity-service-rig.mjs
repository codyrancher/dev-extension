// server.mjs around the room's service: a made-up cluster (capacity-rig.mjs) and server.mjs's own functions as stand-ins.
import { AsyncLocalStorage } from 'node:async_hooks';
import { capacityServiceFor } from '../dev-api/capacity-service.mjs';
import { newSetup } from '../dev-api/workspace-setup.mjs';
import { ANN, DANA, rig } from './capacity-rig.mjs';

export const failure = (status, message) => Object.assign(new Error(message), { status });
export const setupOf = (name) => newSetup({ name, title: 'Fix #1' }, { name, created: true, context: '' });

/**
 * server.mjs around the service: a full machine unless `wants` says otherwise, `calls` what was asked of it and as whom.
 * `over` is put over what the service is handed, given the world, and `on` a world that is there already: a restart.
 */
export async function service({ wants = 4, replicas = {}, rows = [], holdBack = {}, over = () => ({}), on = null } = {}) {
  const world = on || rig();
  const calls = [];
  const saved = [];
  const acting = new AsyncLocalStorage();
  const said = (what, ...args) => {
    calls.push([what, ...args.filter((a) => typeof a !== 'object' || a === null), acting.getStore() || ''].join(' ').trim());
    if (holdBack[what]) {
      throw failure(502, holdBack[what]);
    }
  };
  const instances = new Map();
  const instance = (name, owner = ANN, labels = {}) => instances.set(name, {
    metadata: { name, labels: { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': owner, ...labels } }, spec: { app: 'lte-workspace' },
  });
  const tools = [];

  for (const name of ['lte-a', 'lte-b', 'lte-c']) {
    instance(name);
    if (!on) {
      world.pod(name, wants);
    }
  }
  const callers = { ann: { admin: false, names: [ANN], class: 'page' }, dana: { admin: true, names: [DANA], class: 'page' }, agent: { admin: false, names: [ANN], class: 'workspace' } };
  const callerRequest = new AsyncLocalStorage();
  const api = {
    LABEL_CLUSTER: 'dev.rancher.io/cluster', LABEL_TOOL: 'dev.rancher.io/tool', LABEL_TOOL_OF: 'dev.rancher.io/tool-of', LABEL_WORKSPACE: 'dev.rancher.io/workspace',
    PREVIEW_APP: 'dashboard-preview', TOOL_KINDS: ['dev-server', 'browser'], AUTO_SKIPPED: 'skipped', NAMESPACE: 'dev-system',
    now: () => world.now, failure, k8s: world.k8s, fetch: world.fetch, saToken: () => 'sa', readFile: () => { throw new Error('no /proc'); }, podName: '',
    kube: {
      list: (kind) => (kind === 'instances' ? [...instances.values()] : tools), get: (kind, key) => (kind === 'instances' ? instances.get(key) || null : tools.find((t) => t.metadata.name === key) || null),
    },
    people:              { people: async() => [{ userId: 'u-a', owner: ANN, state: 'active' }], byOwner: async(owner) => (owner === ANN ? { userId: 'u-a', owner } : null) },
    personAs:            async(owner, fn) => acting.run(owner, fn),
    personOf:            async(req) => ({ owner: callers[req].names[0] }),
    personActing:        async() => ({ owner: ANN }),
    meUsers:             { get: async() => [] },
    routeGuard:          { caller: async(req) => callers[req] },
    projectMembersState: { current: null },
    userIsAdmin:         async() => false,
    callerRequest,
    auto:                { holder: true },
    wsSetup:             { records: new Map() },
    wsStatus:            { statuses: { 'lte-p1': { title: 'Menu stays open after Escape' } } },
    devSettings:         () => ({}),
    hubPublish:          () => {},
    registrar:           () => [],
    registrarAnswer:     async() => ({ workspaces: [...instances.keys()].map((name) => ({ name, title: '', replicas: replicas[name] ?? 1 })) }),
    installationNamed:   async(name) => instances.get(name) || null,
    workspaceMoved:      () => {},
    registrarSoon:       () => { api.listed = (api.listed || 0) + 1; },
    workspaceOwnerOf:    (name) => instances.get(name)?.metadata.labels['dev.rancher.io/owner'] || '',
    toolsMoved:          () => {},
    toolNamespacesNow:   async() => tools,
    conversations:       () => rows,
    conversationDoc:     async() => ({ items: Object.fromEntries(rows.map((r) => [r.id, r])) }),
    wsSetupLoad:         () => {},
    wsSetupSave:         (record) => saved.push(JSON.parse(JSON.stringify(record))),
    wsSetupKick:         (name) => said('kick', name),
    wsDeletingNames:     () => new Set(),
    wsStartAsked:        async(name, running) => said(running ? 'start' : 'stop', name) || { name, running },
    startTool:           async(workspace, kind, body, req, as) => said('tool', workspace, kind, as ? `for ${ as.userId }` : ''),
    stopTool:            async(workspace, kind) => said('stopTool', workspace, kind),
    startPersonalTool:   async(kind, req, as) => said('own', kind, as.userId),
    conversationPrepare: async() => true,
    conversationStartNow: async(id, cli) => said('agent', id, cli),
    conversationRest:    async(id) => said('rest', id),
    paneAsleep:          async() => false,
    autoRunFromLine:     async(name, id) => said('run', name, id),
    updateAutoRun:       (name, id, changes) => said('update', name, id, changes.state),
    newId:               () => `${ world.now }${ calls.length }${ Math.random().toString(36).slice(2, 8) }`,
  };
  Object.assign(api, over(world, { instances, callerRequest }));
  const capacity = capacityServiceFor(api);
  const as = (req, fn) => callerRequest.run(req, fn);
  const pass = async(ms) => world.run({ capacity }, ms);

  await pass(30_000);

  return {
    world, capacity, api, calls, saved, instance, tools, as, pass, room: () => world.pods.forEach((p) => {
      p.wants = 0.05;
    }),
  };
}
