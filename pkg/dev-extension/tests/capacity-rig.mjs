// A made-up cluster for the capacity tests: nodes with a kubelet each, workspaces and tools that use what they are told
// to, a ConfigMap that refuses a stale write, and `pods/resize` that keeps whose write a limit is.
import {
  capacityFor, capacityReaderFor, capacityStoreFor,
} from '../dev-api/capacity.mjs';

const GIB = 1024 ** 3;

export function rig({ nodes = [{ name: 'node-1', cores: 12 }], psi = true, resize = true, rights = true, settings = '' } = {}) {
  const world = {
    now: Date.parse('2026-11-12T12:00:00Z'), pods: [], maps: new Map(), patches: [], resize, rights, kubelet: true, settings, other: { 'node-1': 0.8 }, version: 100, proc: null, calls: [], logs: [], begun: [], dropped: [], moved: 0, fail: null, apiMs: 0, setups: [], agents: {}, titles: {},
  };
  const refuse = (status, message) => Object.assign(new Error(message), { status });
  const nodeOf = (name) => nodes.find((n) => n.name === name);
  const used = (name) => Math.min(nodeOf(name).cores, (world.other[name] || 0) + world.pods.filter((p) => p.node === name).reduce((sum, p) => sum + p.useNow(), 0));

  /** Time passes, and what uses the processor has used it. */
  world.pass = (ms) => {
    for (const p of world.pods) {
      p.total += p.useNow() * ms / 1000;
    }
    for (const n of nodes) {
      n.total = (n.total || 1000) + used(n.name) * ms / 1000;
    }
    world.now += ms;
  };

  /** A pod of a workspace or a tool, wanting `cores` and held by its limit. */
  world.pod = (workspace, cores, { tool = '', limit = '4', request = '100m', node = 'node-1', memory = 0.5, owner = 'local---user-aaaaa', labels = true, qosClass = 'Burstable', container = 'workspace', name = '' } = {}) => {
    const namespace = `dev-${ workspace }${ tool ? `-${ tool }` : '' }`;
    const p = {
      workspace, tool, namespace, node, owner, wants: cores, total: 0, template: limit, memory: memory * GIB,
      object: {
        metadata: {
          namespace, name: name || `${ namespace }-7f-abcde`, uid: `uid-${ namespace }-${ name }`, managedFields: [],
          labels: labels ? { [tool ? 'dev.rancher.io/tool' : 'dev.rancher.io/workspace']: tool || workspace } : {},
        },
        spec:   { nodeName: node, containers: [{ name: container, resources: { requests: { cpu: request }, limits: limit ? { cpu: limit } : {} } }] },
        status: { phase: 'Running', qosClass },
      },
    };
    const cpu = (q) => (!q ? Infinity : (String(q).endsWith('m') ? parseInt(q, 10) / 1000 : Number(q)));

    p.limitNow = () => cpu(p.object.spec.containers[0].resources.limits?.cpu);
    p.useNow = () => Math.min(p.wants, p.limitNow());
    world.pods.push(p);

    return p;
  };

  const summary = (name) => {
    const time = new Date(world.now).toISOString();
    const cpu = (total, nano) => ({ time, usageCoreNanoSeconds: Math.round(total * 1e9), usageNanoCores: Math.round(nano * 1e9), ...(psi ? { psi: { some: { avg60: used(name) >= nodeOf(name).cores ? 80 : 10 } } } : {}) });
    const n = nodeOf(name);

    return {
      node: {
        cpu: cpu(n.total || 1000, used(name)), memory: { workingSetBytes: (n.memoryUsed ?? 20) * GIB }, systemContainers: n.k3s ? [{ name: 'kubelet', cpu: cpu(1000 + n.k3s * world.now / 1000, n.k3s), memory: { workingSetBytes: GIB } }, { name: 'pods', cpu: cpu(1000 + world.now / 1000, 1), memory: { workingSetBytes: 2 * GIB } }] : undefined,
      },
      pods: world.pods.filter((p) => p.node === name).map((p) => ({
        podRef:     { namespace: p.namespace, name: p.object.metadata.name, uid: p.object.metadata.uid },
        cpu:        cpu(p.total, p.useNow()),
        memory:     { workingSetBytes: p.memory },
        containers: [{ name: p.object.spec.containers[0].name, cpu: cpu(p.total, p.useNow()) }],
      })),
    };
  };

  async function k8s(path, init = {}) {
    const method = init.method || 'GET';

    world.calls.push(`${ method } ${ path }`);
    if (world.fail?.(method, path)) {
      throw refuse(500, 'the apiserver is not well');
    }
    if (path === '/api/v1/nodes') {
      // A slow apiserver: what asks it waits.
      world.now += world.apiMs;
      if (!world.rights) {
        throw refuse(403, 'nodes is forbidden');
      }

      return {
        items: nodes.map((n) => ({
          metadata: { name: n.name },
          spec:     { unschedulable: n.unschedulable || undefined },
          status:   {
            capacity: { cpu: String(n.cores), memory: '65166836Ki' }, allocatable: { pods: String(n.podsOf || 110) }, addresses: [{ type: 'InternalIP', address: n.name }], conditions: [{ type: 'Ready', status: 'True' }],
          },
        })),
      };
    }
    if (path === '/api/v1') {
      return { resources: [{ name: 'pods' }, ...(world.resize ? [{ name: 'pods/resize' }] : [])] };
    }
    if (path.startsWith('/api/v1/pods?labelSelector=')) {
      const label = decodeURIComponent(path.split('=')[1]);

      return { items: world.pods.filter((p) => label in p.object.metadata.labels).map((p) => structuredClone(p.object)) };
    }
    if (path.startsWith('/api/v1/pods?fieldSelector=')) {
      return { items: world.pods.map((p) => structuredClone(p.object)) };
    }
    const resized = /^\/api\/v1\/namespaces\/([^/]+)\/pods\/([^/]+)\/resize\?fieldManager=(.+)$/.exec(path);

    if (resized && method === 'PATCH') {
      if (!world.rights || world.deny?.(resized[1])) {
        throw refuse(403, 'pods/resize is forbidden');
      }
      const p = world.pods.find((x) => x.namespace === resized[1] && x.object.metadata.name === resized[2]);
      const [change] = JSON.parse(init.body).spec.containers;

      world.patches.push({ namespace: p.namespace, at: world.now, cpu: change.resources.limits.cpu, type: init.headers['content-type'] });
      world.setLimit(p, change.resources.limits.cpu, resized[3]);

      return structuredClone(p.object);
    }
    const map = /^\/api\/v1\/namespaces\/dev-system\/configmaps(?:\/(.+))?$/.exec(path);

    if (map) {
      const name = map[1] || JSON.parse(init.body).metadata.name;
      const held = world.maps.get(name);

      if (method === 'GET') {
        if (!held) {
          throw refuse(404, 'not found');
        }

        return structuredClone(held);
      }
      const body = JSON.parse(init.body);

      if (method === 'POST' ? held : body.metadata.resourceVersion !== held?.metadata.resourceVersion) {
        throw refuse(409, 'the object has been modified');
      }
      body.metadata.resourceVersion = String(++world.version);
      world.maps.set(name, body);

      return structuredClone(body);
    }
    throw refuse(404, `nothing at ${ path }`);
  }

  /** A limit written by `manager`, who then owns it, as the apiserver's managedFields say. */
  world.setLimit = (p, cpu, manager) => {
    const { metadata, spec } = p.object;
    const [c] = spec.containers;

    c.resources.limits = { ...c.resources.limits, cpu };
    metadata.managedFields = [...metadata.managedFields.filter((f) => f.subresource !== 'resize'), {
      manager, operation: 'Update', subresource: 'resize', time: new Date(world.now).toISOString(), fieldsV1: { 'f:spec': { 'f:containers': { [`k:{"name":"${ c.name }"}`]: { 'f:resources': { 'f:limits': { 'f:cpu': {} } } } } } },
    }];
  };

  const fetch = async(url, init) => {
    const name = new URL(url).hostname;

    world.asked = { url, authorization: init.headers.authorization };
    if (!world.kubelet || !world.rights) {
      throw new Error('fetch failed');
    }

    return { ok: true, status: 200, json: async() => summary(name) };
  };

  /** One dev-api process on this cluster; a second is a restart, or the other half of a roll. */
  world.process = ({ holder = true } = {}) => {
    const process = { holder };
    const log = (line) => world.logs.push(line);
    const begin = Object.fromEntries(['workspace', 'start', 'tool', 'agent', 'run'].map((kind) => [kind, async(entry) => {
      world.begun.push(entry.key || `workspace:${ entry.workspace }`);
      await world.beginning?.(entry, process);
      const setup = world.setups.find((s) => s.name === entry.workspace);

      if (kind === 'workspace' && setup) {
        setup.inLine = '';
        setup.settingUp = true;
      }
    }]));

    process.reader = capacityReaderFor({
      k8s, fetch, token: () => 'sa-token', now: () => world.now, log, podPath: '', readFile: (file) => {
        if (!world.proc) {
          throw new Error('no /proc');
        }

        return world.proc(file);
      },
    });
    process.store = capacityStoreFor({ k8s, namespace: 'dev-system' });
    process.capacity = capacityFor({
      k8s, reader: process.reader, store: process.store, settings: () => world.settings, holder: () => process.holder, now: () => world.now, log, begin,
      places:     () => [...world.pods.map((p) => ({ namespace: p.namespace, workspace: p.workspace, tool: p.tool, own: p.tool.startsWith('u-'), label: '', owner: p.owner, since: '' })), ...(world.made || [])],
      titles:     (workspace) => world.titles[workspace] || {},
      agents:     (workspace) => world.agents[workspace] || [],
      setups:     () => world.setups,
      dropped:    async(entry) => world.dropped.push(entry.key),
      gone:       (entry) => !!world.goneWorkspaces?.includes(entry.workspace),
      deployment: async(namespace) => {
        const p = world.pods.find((x) => x.namespace === namespace);

        return p && { spec: { template: { spec: { containers: [{ name: p.object.spec.containers[0].name, resources: { limits: p.template ? { cpu: p.template } : {} } }] } } } };
      },
      moved: () => {
        world.moved += 1;
      },
    });

    return process;
  };

  /** Let `ms` pass a look at a time, the machine read and the line looked at as dev-api's loops do. */
  world.run = async(process, ms, step = 15_000) => {
    for (let t = 0; t < ms; t += step) {
      world.pass(step);
      await process.capacity.look();
      await process.capacity.tick();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  Object.assign(world, { k8s, fetch });
  world.line = () => JSON.parse(world.maps.get('dev-capacity')?.data['line.json'] || '{"entries":[]}');

  return world;
}

/** Whom an answer is for. */
export function who(owner, { admin = false, roles = {}, many = false } = {}) {
  return {
    names: new Set([owner]), admin, many, role: (workspace) => roles[workspace] || 'none', ownerName: (name) => (name === 'local---user-bbbbb' ? 'Dana' : 'Sam'),
  };
}
export const ANN = 'local---user-aaaaa';
export const DANA = 'local---user-bbbbb';
