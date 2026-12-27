// What Workbench's own pods ask of the node, and how long their probes wait for an answer (the overload release: S1 to
// S3 of designs/capacity/spec.md). Pure, for node tests; api-bootstrap.ts and agent.ts read the cluster and write it.
//
// A container that asks for nothing is BestEffort: on a full machine all of those share one cgroup of weight 1 beside
// the workspaces' hundreds, and they are the first the kernel kills. On 2026-12-27 that starved dev-api, the
// aggregator, the shared browser and the agent pod until Workbench stopped answering.
//
// A request is a share and a place in the scheduler's sums. No limit is set: a memory limit kills a service at a peak
// nobody has measured, and a CPU limit slows it on an idle machine. An administrator's own resources are never changed.
import { installQuantity } from './install-checks.mjs';

/**
 * What each asks for on a node of SERVICE_FULL_NODE's size, in thousandths of a CPU and MiB: 2 CPU and 5.75 GiB in all.
 * @type {Record<string, { cpu: number, memory: number }>}
 */
export const SERVICE_REQUESTS = {
  'dev-api':               { cpu: 500, memory: 512 },
  'ui-aggregator-api':     { cpu: 200, memory: 128 },
  'external-services-api': { cpu: 100, memory: 128 },
  'github-browser':        { cpu: 200, memory: 1024 },
  agent:                   { cpu: 1000, memory: 4096 },
};

/**
 * A smaller node is asked for proportionally less, so together they never take more than a sixth of its CPU: the
 * smallest machine setup takes (install-checks.mjs, 2 CPU and 8 GiB) keeps room for a workspace and its dev server.
 */
export const SERVICE_FULL_NODE = { cpu: 12_000, memory: 48 * 1024 };

/** What must stay free beside a request: a workspace for the whole of it, and for a quarter only what other pods may take meanwhile. */
const SERVICE_SHARES = [
  { share: 1, spare: { cpu: 500, memory: 2048 } },
  { share: 0.25, spare: { cpu: 100, memory: 256 } },
];

/** On the object that carries a request: what Workbench wrote there, so anything else in its place is an administrator's. */
export const SERVICE_REQUESTS_ANNOTATION = 'dev.rancher.io/requests';

/** How long a service that did not fit asks for nothing, before a page tries again. */
export const SERVICE_HOLD_MS = 24 * 60 * 60_000;

/** How long after a write the page looks whether the new pod found room. */
export const SERVICE_LOOK_MS = 60_000;

/**
 * Readiness that fits a slow answer: five seconds for each, and a minute of misses before the Service lets a pod go.
 * Kubernetes' defaults, one second and three misses, took dev-api out of its Service while it was only slow. There is
 * one pod of each, so nothing else could answer sooner; a container that exits is not Ready at once, whatever this says.
 * @type {Record<string, { periodSeconds: number, timeoutSeconds: number, failureThreshold: number }>}
 */
export const SERVICE_READINESS = {
  'dev-api':               { periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 6 },
  'ui-aggregator-api':     { periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 12 },
  'external-services-api': { periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 12 },
};

const cpuOf = (quantity) => Math.round(installQuantity(quantity) * 1000);
const memoryOf = (quantity) => Math.floor(installQuantity(quantity) / 1024 ** 2);
const amountOf = (requests) => ({ cpu: cpuOf(requests?.cpu), memory: memoryOf(requests?.memory) });
const same = (a, b) => (a?.cpu || 0) === (b?.cpu || 0) && (a?.memory || 0) === (b?.memory || 0);

function parsed(text) {
  try {
    return JSON.parse(text) || null;
  } catch {
    return null;
  }
}

/**
 * The room on a cluster's node, `{ size, left }`, from its Nodes: what can be given out, less what Rancher counts its
 * pods as asking for. Of several, the one with the most CPU left. null when it cannot be told.
 */
export function serviceRoom(nodes) {
  const rooms = [];

  for (const node of nodes || []) {
    const asked = parsed(node?.metadata?.annotations?.['management.cattle.io/pod-requests']);
    const size = amountOf(node?.status?.allocatable);

    if (asked?.cpu && asked?.memory && size.cpu && size.memory && !node.spec?.unschedulable) {
      const used = amountOf(asked);

      rooms.push({ size, left: { cpu: size.cpu - used.cpu, memory: size.memory - used.memory } });
    }
  }

  return rooms.sort((a, b) => b.left.cpu - a.left.cpu)[0] || null;
}

/** What `name` may ask for in this room, `{ cpu, memory, full }`: all of it, a quarter, or null for nothing. `has` is what it asks for already. */
function requestFor(name, room, has = null) {
  const scale = Math.min(1, room.size.cpu / SERVICE_FULL_NODE.cpu, room.size.memory / SERVICE_FULL_NODE.memory);

  for (const { share, spare } of SERVICE_SHARES) {
    const cpu = Math.max(10, Math.round(SERVICE_REQUESTS[name].cpu * scale * share));
    const memory = Math.max(16, Math.round(SERVICE_REQUESTS[name].memory * scale * share));
    // One that asks for this much already takes no more of the node than it did.
    const free = has && has.cpu >= cpu && has.memory >= memory ? SERVICE_SHARES[1].spare : spare;

    if (room.left.cpu >= cpu + free.cpu && room.left.memory >= memory + free.memory) {
      return { cpu, memory, full: share === 1 };
    }
  }

  return null;
}

/** A request as a container's `resources.requests` says it; null takes one away in a merge patch. */
export function serviceRequestsOf(request) {
  return request?.cpu ? { cpu: `${ request.cpu }m`, memory: `${ request.memory }Mi` } : null;
}

/** What `SERVICE_REQUESTS_ANNOTATION` says of a request: its amounts, whether it is all there is to ask for, and until when nothing is asked. */
export function serviceRequestsRecord(request) {
  return JSON.stringify({
    cpu: request?.cpu || 0, memory: request?.memory || 0, full: !!request?.full, ...(request?.heldUntil ? { heldUntil: request.heldUntil } : {}),
  });
}

/** Whether Workbench last wrote all there is to ask for on `object`: nothing more to look for until its next roll. */
export function serviceAsksInFull(object) {
  return !!parsed(object?.metadata?.annotations?.[SERVICE_REQUESTS_ANNOTATION])?.full;
}

/** What a container asks for now (`has`, null for nothing), whether that is Workbench's to change, and what was recorded of it. */
function standing(object, resources) {
  const record = parsed(object?.metadata?.annotations?.[SERVICE_REQUESTS_ANNOTATION]);
  const set = ['requests', 'limits', 'claims'].some((key) => Object.keys(resources?.[key] || {}).length);
  const has = set ? amountOf(resources.requests) : null;
  const ours = !set || (!resources.limits && !resources.claims && !!record && same(record, has));

  return { has, ours, record };
}

/**
 * What a service's container is to ask for from its next pod on, or undefined to leave it as it is. `rolling`: its pods
 * are being replaced for a release, when a new one has to fit beside the old, so it may come to less than now;
 * otherwise it is only ever raised, since a change replaces the pod. `waits`: its new pod found no room, so it asks for
 * nothing for a day. `alone`: its old pod goes first (Recreate), which gives back what that one asked for.
 *
 * What is given is taken from `room.left`, so the services written in one load do not all count the same room.
 */
export function serviceRequestNext({
  name, object, resources, room, rolling = false, waits = false, alone = false, now = Date.now(),
}) {
  const { has, ours, record } = standing(object, resources);

  if (!ours) {
    return undefined;
  }
  if (waits) {
    return has ? { cpu: 0, memory: 0, heldUntil: new Date(now + SERVICE_HOLD_MS).toISOString() } : undefined;
  }
  if (!room || Date.parse(record?.heldUntil || '') > now) {
    return undefined;
  }
  const given = alone && has ? has : { cpu: 0, memory: 0 };
  const free = { size: room.size, left: { cpu: room.left.cpu + given.cpu, memory: room.left.memory + given.memory } };
  const request = requestFor(name, free, has);

  if (!rolling && (request?.cpu || 0) <= (has?.cpu || 0)) {
    return undefined;
  }
  room.left.cpu -= (request?.cpu || 0) - given.cpu;
  room.left.memory -= (request?.memory || 0) - given.memory;

  return same(request, has) && !!request?.full === !!record?.full ? undefined : request || { cpu: 0, memory: 0 };
}

/** Whether a pod was never placed because the node has too little CPU or memory left. */
export function podWaitsForRoom(pod) {
  const placed = (pod?.status?.conditions || []).find((c) => c?.type === 'PodScheduled');

  return !pod?.metadata?.deletionTimestamp && !pod?.spec?.nodeName && placed?.status === 'False' && /Insufficient (?:cpu|memory)/.test(placed.message || '');
}

/**
 * What the agent pod's namespace gives a container that asks for nothing (a LimitRange), or undefined to leave it: the
 * agent pod's requests from its next start on. They are not in its Deployment, where any change to the template
 * replaces the pod and ends every chat and terminal in it; a LimitRange is read only when a pod is made, whatever made
 * it, and with no more than a `defaultRequest` it sets no limit.
 *
 * The old pod goes before the new one comes, so a new one with no room would mean no agent at all. So this follows the
 * room at every load, down as well as up, and when a new one waits for room the next asks for nothing, for a day.
 */
export function agentRequestNext({
  limitRange, pods, room, now = Date.now(),
}) {
  const limits = limitRange?.spec?.limits || [];
  const { has, ours, record } = standing(limitRange, { requests: limits[0]?.defaultRequest });

  // Anything beside our one `defaultRequest` is an administrator's.
  if (!ours || limits.length > 1 || Object.keys(limits[0] || {}).some((key) => !['type', 'defaultRequest'].includes(key))) {
    return undefined;
  }
  if ((pods || []).some(podWaitsForRoom)) {
    return has ? { cpu: 0, memory: 0, heldUntil: new Date(now + SERVICE_HOLD_MS).toISOString() } : undefined;
  }
  if (!room || Date.parse(record?.heldUntil || '') > now) {
    return undefined;
  }
  const left = { ...room.left };

  // What the pod there now asks for is free by the time the next one is made.
  for (const pod of (pods || []).filter((p) => p?.spec?.nodeName)) {
    for (const container of pod.spec.containers || []) {
      const own = amountOf(container.resources?.requests);

      left.cpu += own.cpu;
      left.memory += own.memory;
    }
  }
  const request = requestFor('agent', { size: room.size, left });

  return same(request, has) ? undefined : request || { cpu: 0, memory: 0 };
}

/** Whether an agent pod that waits for room would find it if it were made again: a LimitRange gave it requests, and there is none that would now. */
export function agentPodStuck(pod, limitRange) {
  return podWaitsForRoom(pod) && !!pod.metadata?.annotations?.['kubernetes.io/limit-ranger'] && !limitRange?.spec?.limits?.length;
}

/** The LimitRange that says it, from the one that is there (or none). */
export function agentLimitRange({
  live, namespace, name, labels, request,
}) {
  const requests = serviceRequestsOf(request);

  return {
    ...(live || {}),
    apiVersion: 'v1',
    kind:       'LimitRange',
    metadata:   {
      ...(live?.metadata || {}),
      namespace,
      name,
      labels:      { ...(live?.metadata?.labels || {}), ...labels },
      annotations: { ...(live?.metadata?.annotations || {}), [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) },
    },
    spec: { limits: requests ? [{ type: 'Container', defaultRequest: requests }] : [] },
  };
}
