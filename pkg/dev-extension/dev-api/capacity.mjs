// The room on this Rancher, read and acted on: how much of each node is in use, the line of what waits for room, and
// the governor that slows the largest workspaces while the machine is full (designs/capacity/spec.md).
//
// The rules and the words are ../capacity.mjs's, tested alone. Here is what touches the cluster:
//
//   - reading: each kubelet's /stats/summary with this service's own token (`get` on `nodes/stats` and nothing wider,
//     since `nodes/proxy` would let its holder run commands in any pod), and /proc for the node this runs on, which
//     needs no right and answers when a starved kubelet does not;
//   - the line: one ConfigMap, written with the resourceVersion it was read at, so that two processes during a roll
//     cannot undo each other. An entry names whom it is for and never holds a credential: it is started later as that
//     person, the way an automation is;
//   - the governor: `pods/resize`, on Workbench's own workspace and tool pods only, by the Lease's holder only.
//
// A reading or a write that fails means there is room. The guard is there to keep Workbench answering, so it must never
// be the reason nothing starts.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `capacity` or `CAPACITY_`.
import {
  CAPACITY_AGENT_COMING_MS, CAPACITY_COMMAND_CORES, CAPACITY_GIB, CAPACITY_LATE_MS, CAPACITY_PASSES, CAPACITY_ROOM_MS, CAPACITY_SERVED_MS, CAPACITY_SLOWED_NOTE, CAPACITY_WRITE_MS, capacitySlow,
  capacityAsk, capacityAsksFirst, capacityComing, capacityCores, capacityDoing, capacityEffective, capacityGovern, capacityHealth, capacityLevel, capacityLine,
  capacityMayStart, capacityNodeForNew, capacityOrder, capacityQuantity, capacityReserve, capacitySettingsFrom, capacitySetupNote, capacityShort, capacityStillComing, capacityText,
} from '../capacity.mjs';
import { identityQuoted, identityTitle } from '../workspace-identity.mjs';

/** Where the line is kept, in dev-api's namespace. */
export const CAPACITY_MAP = 'dev-capacity';
const CAPACITY_KEY = 'line.json';

/** How often the machine is read, and the governor looks. */
export const CAPACITY_READ_MS = 15_000;
/** How often the line is looked at. */
export const CAPACITY_TICK_MS = 5_000;
/** The minute use is measured over, with room for a late reading. */
const CAPACITY_WINDOW_MS = 75_000;
/** The longest one node may take to answer. */
const CAPACITY_WAIT_MS = 10_000;
/** How old the last good reading may be before there is said to be room. */
const CAPACITY_BLIND_MS = 90_000;
/** How long an entry that ended is still told of, for the bell; one that failed is there for whoever was away. */
const CAPACITY_ENDED_MS = 60 * 60_000;
const CAPACITY_FAILED_MS = 24 * 60 * 60_000;
const CAPACITY_ENDED_MOST = 200;
/** How many times a start from the line is tried, and how long apart. */
const CAPACITY_TRIES = 3;
const CAPACITY_RETRY_MS = 30_000;
/** How long a start that Rancher itself did not answer is asked again, as while its webhook restarts: none of its tries. */
const CAPACITY_UNANSWERED_MS = 10 * 60_000;
/** How long a setup that was let go counts as being set up before its own record has to say so. */
const CAPACITY_LET_GO_MS = 10_000;
/** Starts made in one look at the line. */
const CAPACITY_STARTS = 5;
/** A chat in line whose agent runs was woken by its person meanwhile. One this new may only have been listed before its rest. */
const CAPACITY_UP_MS = 20_000;
/** A rate covers this long, so what it says of a pod sooner is of its first seconds alone. */
const CAPACITY_SEEN_MS = 60_000;
/** Limits written at once: one after another they would take a slow apiserver longer than the machine has. */
const CAPACITY_WRITES = 5;
/** Rows of what uses the most. */
const CAPACITY_USERS = 9;
/** A server that used next to nothing for this long has nobody looking at it. */
const CAPACITY_QUIET_MS = 10 * 60_000;
const CAPACITY_QUIET_CORES = 0.05;
/** Whose write a limit is, in the pod's managedFields: the only record of what the governor lowered. */
export const CAPACITY_MANAGER = 'dev-api-capacity';
/** How long an apiserver's answer about `pods/resize` is believed, and a refusal of a write. */
const CAPACITY_SUPPORT_MS = 60 * 60_000;
const CAPACITY_REFUSED_MS = 5 * 60_000;
/** How long a Deployment's template is believed. */
const CAPACITY_TEMPLATE_MS = 60_000;

const CAPACITY_BLIND_NOTE = 'How much is in use could not be read, so nothing waits.';

// -- Reading ---------------------------------------------------------------------------------

/** `64Gi`, `512M`, `1000`, in bytes. */
export function capacityBytes(quantity) {
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T|m)?$/.exec(String(quantity ?? ''));

  return m ? Number(m[1]) * ({
    Ki: 1024, Mi: 1024 ** 2, Gi: CAPACITY_GIB, Ti: 1024 ** 4, k: 1e3, M: 1e6, G: 1e9, T: 1e12, m: 1e-3,
  }[m[2]] || 1) : 0;
}

/**
 * The host's numbers from the /proc of a container on it, which shows the host's and not the container's.
 * `ticks` are processor ticks used, a hundred a second and core; null without them.
 */
export function capacityProc({ stat = '', pressure = '', meminfo = '' }) {
  const cpu = /^cpu\s+(.+)$/m.exec(stat)?.[1].trim().split(/\s+/).map(Number) || [];
  const kb = (name) => Number(new RegExp(`^${ name }:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] || 0) * 1024;
  const total = kb('MemTotal');

  if (cpu.length < 8 || !total) {
    return null;
  }
  const [user, nice, system, , , irq, softirq, steal] = cpu;

  return {
    cores:      (stat.match(/^cpu\d+\s/gm) || []).length,
    ticks:      user + nice + system + irq + softirq + steal,
    pressure:   Number(/^some .*avg60=([\d.]+)/m.exec(pressure)?.[1] || 0),
    memory:     total,
    memoryUsed: Math.max(0, total - kb('MemAvailable')),
  };
}

/** Counters read over time, answered as a rate over the last minute. */
function capacityRates() {
  const kept = new Map();

  return {
    /** Add one reading of `key`, in core seconds at `at` ms; the rate in cores, or null with one reading. */
    add(key, at, value) {
      const last = kept.get(key) || [];
      // A counter that went back is another container's under the same name.
      const samples = last.length && last.at(-1).value > value ? [] : last;

      if (!samples.length || at > samples.at(-1).at) {
        samples.push({ at, value });
      }
      while (samples.length > 1 && at - samples[0].at > CAPACITY_WINDOW_MS) {
        samples.shift();
      }
      kept.set(key, samples);
      const first = samples[0];
      const span = samples.at(-1).at - first.at;

      return span > 0 ? { cores: 1000 * (samples.at(-1).value - first.value) / span, span } : null;
    },
    keep(now) {
      for (const [key, samples] of kept) {
        if (now - samples.at(-1).at > 2 * CAPACITY_WINDOW_MS) {
          kept.delete(key);
        }
      }
    },
  };
}

/**
 * Reads the nodes.
 *
 * @param k8s The apiserver client.
 * @param fetch For the kubelets, which answer with a certificate of the cluster's own (NODE_EXTRA_CA_CERTS): one that
 *   does not verify is never sent the token, and that node is read from /proc or not at all.
 * @returns `{ read(), last(), api(), kubelet() }`; `last()` is `{ at, nodes, pods }`, or null while there is nothing
 *   recent enough. `api()` is capacitySlow's of the apiserver's last answer; `apiMs()` and `kubelet()` the ms they take.
 */
export function capacityReaderFor({
  k8s, fetch, token, readFile, podPath = '', now = Date.now, log = () => {},
}) {
  const rates = capacityRates();
  const quiet = new Map();
  let held = null;
  let own = '';
  let said = '';
  let api = null;
  let asking = 0;
  let kubelet = 0;

  /** The nodes, and how long the apiserver took to say, an answer that never came too. */
  async function nodesNow() {
    const asked = now();

    asking = asked;
    try {
      return (await k8s('/api/v1/nodes', { signal: AbortSignal.timeout(CAPACITY_WAIT_MS) })).items || [];
    } finally {
      asking = 0;
      api = capacitySlow(now() - asked, api, now());
    }
  }

  function proc() {
    const text = (file) => {
      try {
        return readFile(file);
      } catch {
        return '';
      }
    };

    return capacityProc({ stat: text('/proc/stat'), pressure: text('/proc/pressure/cpu'), meminfo: text('/proc/meminfo') });
  }

  async function summary(address) {
    const host = address.includes(':') ? `[${ address }]` : address;
    const response = await fetch(`https://${ host }:10250/stats/summary?only_cpu_and_memory=true`, {
      headers: { authorization: `Bearer ${ token() }` }, redirect: 'error', signal: AbortSignal.timeout(CAPACITY_WAIT_MS),
    });

    if (!response.ok) {
      throw new Error(`${ response.status } from the kubelet`);
    }

    return response.json();
  }

  /** A counter's rate over the minute; what the kubelet says of the last seconds, until there are two readings. */
  function coresOf(key, cpu, at) {
    const rate = rates.add(key, Date.parse(cpu?.time || '') || at, (cpu?.usageCoreNanoSeconds || 0) / 1e9);

    return { cores: rate ? rate.cores : (cpu?.usageNanoCores || 0) / 1e9, span: rate?.span || 0 };
  }

  function podsOf(node, body, at, into) {
    for (const pod of body.pods || []) {
      const key = `${ pod.podRef?.namespace }/${ pod.podRef?.name }`;
      const { cores, span } = coresOf(key, pod.cpu, at);
      const containers = Object.fromEntries((pod.containers || []).map((c) => [c.name, coresOf(`${ key }/${ c.name }`, c.cpu, at).cores]));

      into.set(key, {
        namespace: pod.podRef?.namespace, name: pod.podRef?.name, uid: pod.podRef?.uid || '', node, cores, memory: pod.memory?.workingSetBytes || 0, wait: pod.cpu?.psi?.some?.avg10 || 0, containers,
        // Not one nanosecond over most of a minute: its processes were stopped by hand, not idle.
        frozen: cores === 0 && span >= 40_000,
      });
    }
  }

  async function readNode(item, only, pods, at) {
    const name = item.metadata?.name || '';
    const allocatable = item.status?.allocatable || {};
    const condition = (type) => (item.status?.conditions || []).some((c) => c.type === type && c.status === 'True');
    const node = {
      name,
      cores:          capacityCores(item.status?.capacity?.cpu) || 0,
      memory:         capacityBytes(item.status?.capacity?.memory),
      memoryUsed:     0,
      used:           0,
      pressure:       0,
      pods:           0,
      podsOf:         capacityBytes(allocatable.pods),
      schedulable:    !item.spec?.unschedulable && condition('Ready') && !(item.spec?.taints || []).some((t) => t.effect !== 'PreferNoSchedule'),
      memoryPressure: condition('MemoryPressure'),
      read:           '',
    };
    const address = (item.status?.addresses || []).find((a) => a.type === 'InternalIP')?.address || '';

    try {
      const body = await summary(address);

      if (!body?.node?.cpu) {
        throw new Error('the kubelet answered without the node\'s use');
      }
      node.used = coresOf(`node ${ name }`, body.node.cpu, at).cores;
      node.pressure = body.node.cpu.psi?.some?.avg60 || 0;
      node.memoryUsed = body.node.memory?.workingSetBytes || 0;
      node.pods = (body.pods || []).length;
      node.read = 'kubelet';
      for (const [part, called] of [['k3s', 'kubelet'], ['podsUse', 'pods']]) {
        const group = (body.node.systemContainers || []).find((c) => c.name === called);

        node[part] = group ? { cores: coresOf(`node ${ name } ${ called }`, group.cpu, at).cores, memory: group.memory?.workingSetBytes || 0, wait: group.cpu?.psi?.some?.avg10 || 0 } : null;
      }
      podsOf(name, body, at, pods);
    } catch (e) {
      const why = `${ name }: ${ e?.cause?.code || e?.message || e }`;

      if (said !== why) {
        said = why;
        log(`the kubelet of ${ why }`);
      }
    }
    if (only || name === own) {
      procInto(node, at);
    }

    return node;
  }

  /** The node this runs on, from /proc: its memory always, which the sidebar shows too, and the rest where the kubelet did not say. */
  function procInto(node, at) {
    const here = proc();

    if (!here) {
      return;
    }
    const rate = rates.add('proc', at, here.ticks / 100);

    node.memory = here.memory;
    node.memoryUsed = here.memoryUsed;
    node.cores = node.cores || here.cores;
    node.pressure = node.pressure || here.pressure;
    if (!node.read && rate) {
      node.used = rate.cores;
      node.read = 'proc';
    }
  }

  /** With more than one node, how much of each is asked for already, which is what the scheduler goes by. */
  async function requested(nodes) {
    const list = await k8s('/api/v1/pods?fieldSelector=status.phase%21%3DSucceeded%2Cstatus.phase%21%3DFailed', { signal: AbortSignal.timeout(CAPACITY_WAIT_MS) });

    for (const node of nodes) {
      const asks = (list.items || []).filter((pod) => pod.spec?.nodeName === node.name).flatMap((pod) => pod.spec.containers || []).map((c) => c.resources?.requests || {});
      const sum = (of) => asks.reduce((total, r) => total + of(r), 0);

      node.requested = sum((r) => capacityCores(r.cpu) || 0) / (node.cores || 1) + sum((r) => capacityBytes(r.memory)) / (node.memory || 1);
    }
  }

  async function read() {
    const at = now();
    const pods = new Map();
    let items = null;

    try {
      items = await nodesNow();
      if (items.length > 1 && !own && podPath) {
        own = String((await k8s(podPath)).spec?.nodeName || '');
      }
    } catch (e) {
      const why = `nodes: ${ e?.message || e }`;

      if (said !== why) {
        said = why;
        log(`the ${ why }`);
      }
    }
    const asked = now();
    // Without the right to read nodes yet, as in the minutes after an update, the one this runs on is still seen.
    const nodes = items?.length ? await Promise.all(items.map((item) => readNode(item, items.length === 1, pods, at))) : [{
      name: '', cores: 0, used: 0, pressure: 0, memory: 0, memoryUsed: 0, pods: 0, podsOf: 0, schedulable: true, read: '',
    }];

    kubelet = now() - asked;
    if (!items?.length) {
      procInto(nodes[0], at);
    }
    if (nodes.length > 1) {
      await requested(nodes).catch(() => {});
    }
    rates.keep(at);
    const good = nodes.filter((node) => node.read && node.cores > 0);

    if (good.length) {
      held = { at, nodes: good, pods };
      for (const [key, pod] of pods) {
        // When each pod was last seen working, so that a page can say for how long it has not been.
        const was = quiet.get(key) || { server: at, idle: at, busy: at };

        quiet.set(key, {
          server: pod.cores >= CAPACITY_QUIET_CORES ? at : was.server, idle: pod.cores >= CAPACITY_COMMAND_CORES ? at : was.idle, busy: pod.cores < CAPACITY_COMMAND_CORES ? at : was.busy,
        });
      }
      for (const key of quiet.keys()) {
        if (!pods.has(key)) {
          quiet.delete(key);
        }
      }
    }

    return good.length ? held : null;
  }

  return {
    read,
    last:    () => (held && now() - held.at < CAPACITY_BLIND_MS ? held : null),
    quiet:   (key) => quiet.get(key) || null,
    api:     () => api,
    /** How long the apiserver takes to answer, one it has not answered yet as long as it has waited. */
    apiMs:   () => Math.max(api?.ms || 0, asking ? now() - asking : 0),
    kubelet: () => kubelet,
  };
}

// -- The line's store --------------------------------------------------------------------------

function capacityEmpty() {
  return {
    v: 1, entries: [], going: [], starts: [], ended: [], served: {},
  };
}

/** The line in its ConfigMap. Every change is made to what is there now, and made again when somebody else wrote first. */
export function capacityStoreFor({ k8s, namespace }) {
  const url = `/api/v1/namespaces/${ namespace }/configmaps`;
  let doc = null;
  let version = '';

  async function load() {
    const map = await k8s(`${ url }/${ CAPACITY_MAP }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
    let kept = null;

    try {
      kept = JSON.parse(map?.data?.[CAPACITY_KEY] || 'null');
    } catch { /* not ours to repair: an unreadable line is an empty one, and the setups in it are put back by the tick */ }
    version = map?.metadata?.resourceVersion || '';
    const empty = capacityEmpty();

    doc = { ...empty };
    for (const key of ['entries', 'going', 'starts', 'ended']) {
      doc[key] = Array.isArray(kept?.[key]) ? kept[key] : empty[key];
    }
    doc.served = kept?.served && typeof kept.served === 'object' ? kept.served : {};

    return doc;
  }

  async function write(next) {
    const body = {
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        namespace, name: CAPACITY_MAP, labels: { 'dev.rancher.io/kind': 'capacity' }, ...(version ? { resourceVersion: version } : {}),
      },
      data: { [CAPACITY_KEY]: JSON.stringify(next) },
    };
    const saved = await k8s(version ? `${ url }/${ CAPACITY_MAP }` : url, { method: version ? 'PUT' : 'POST', body: JSON.stringify(body) });

    version = saved.metadata?.resourceVersion || '';
    doc = next;
  }

  /** Change the line with `fn`, which edits the copy it is given and may be run again; `false` from it writes nothing. */
  async function change(fn) {
    for (let tries = 0; ; tries++) {
      const next = JSON.parse(JSON.stringify(doc || await load()));

      if (fn(next) === false) {
        return doc;
      }
      try {
        await write(next);

        return doc;
      } catch (e) {
        if (![404, 409].includes(e?.status) || tries >= 4) {
          throw e;
        }
        await load();
      }
    }
  }

  return { load, change, get: () => doc };
}

// -- The guard, the line and the governor ------------------------------------------------------

/** What of a tool's request may be kept until later: its lease, and values that are plain words. Null when some may not. */
export function capacityKeptBody(body) {
  const values = Object.entries(body?.values || {});
  const plain = ([key, value]) => ['string', 'number', 'boolean'].includes(typeof value) && String(value).length <= 300 && !/token|passw|secret|credential|key/i.test(key) && !/:\/\/[^/]*@/.test(String(value));

  if (!values.every(plain)) {
    return null;
  }

  return { ...(Number(body?.minutes) > 0 ? { minutes: Number(body.minutes) } : {}), ...(values.length ? { values: Object.fromEntries(values) } : {}) };
}

/** Whether a container's processor limit was last written by the governor, and when; null when it was not. */
export function capacityOursAt(pod, container) {
  for (const field of pod.metadata?.managedFields || []) {
    const spec = field.fieldsV1?.['f:spec']?.['f:containers']?.[`k:{"name":"${ container }"}`]?.['f:resources']?.['f:limits'];

    if (field.manager === CAPACITY_MANAGER && spec && 'f:cpu' in spec) {
      return Date.parse(field.time || '') || 0;
    }
  }

  return null;
}

/**
 * The whole of it.
 *
 * @param reader      `capacityReaderFor`'s.
 * @param store       `capacityStoreFor`'s.
 * @param settings    `() => ` the `capacity` setting as it is kept.
 * @param holder      `() => ` whether this process holds the Lease.
 * @param places      `() => [{ namespace, workspace, tool, own, label, owner, since }]`: every workspace's and tool's namespace.
 * @param titles      `(workspace) => { title, about }`: its own title, and that of its issue or pull request; '' for none.
 * @param agents      `(workspace) => [{ state: 'working' | 'asked', since }]`.
 * @param setups      `() => [{ name, inLine, settingUp, underway, failed, owner, title }]`: the setups being carried, and the failed ones.
 * @param begin       By kind, `(entry) => Promise`: start it now, as its owner. `workspace` lets its setup go on.
 * @param dropped     `(entry) => Promise`: it was taken out of line.
 * @param gone        `(entry) => ` whether what it is for is not there any more.
 * @param up          `(entry) => ` whether the agent of a chat that waits for one runs already, or a promise of it.
 * @param deployment  `(namespace) => ` the Deployment there, whose template says what each limit is.
 * @param moved       `(entry | null) => void`: somebody's answer changed.
 */
export function capacityFor({
  k8s, reader, store, settings: settingsNow, holder, places, titles = () => ({}), agents = () => [], setups = () => [], begin, dropped = async() => {}, gone = () => false, up = () => false,
  deployment = async() => null, moved = () => {}, now = Date.now, newId = () => Math.random().toString(36).slice(2, 12), log = () => {},
}) {
  const levels = new Map();
  /** What this process is starting from the line; anything else in `going` was another's, and is started again. */
  const starting = new Set();
  const slowed = new Map();
  const written = new Map();
  const letGo = new Map();
  let support = null;
  /** The namespaces a write was refused in, and until when each is left alone: a policy may refuse one and no other. */
  const refused = new Map();
  /** When somebody last waited for each node's processor. Forgotten by a restart, which gives back a little early. */
  const wantedAt = new Map();
  /** By start, what this process saw of it: `{ node, since, placed, left, cores, memory }`. */
  const seen = new Map();
  let governed = false;
  let slowSaid = false;
  let wasHolder = false;
  let turn = Promise.resolve();

  const settings = () => capacitySettingsFrom(settingsNow());

  /** One admission at a time, so that thirteen presses at once each count the ones before. */
  function inTurn(fn) {
    const run = turn.then(fn);

    turn = run.catch(() => {});

    return run;
  }

  // -- What it is called

  const titleOf = (workspace) => {
    const { title, about } = titles(workspace);

    return identityTitle({ name: workspace, title }, about);
  };

  /** What an entry says it is, a bare workspace name in it as the pages call it: in quotes in a tool's "Dev server for “…”". */
  function called({ kind, what, workspace }) {
    if (kind === 'tool' && what.endsWith(` for ${ workspace }`)) {
      return `${ what.slice(0, -workspace.length) }${ identityQuoted(titleOf(workspace)) }`;
    }

    return what === workspace ? titleOf(workspace) : what;
  }

  // -- What there is

  function podsIn(reading, namespace) {
    // A namespace may hold pods the person made there; the workspace's or the tool's own carry its Deployment's name.
    return [...reading.pods.values()].filter((pod) => pod.namespace === namespace && pod.name.startsWith(`${ namespace }-`));
  }

  function useOf(reading, namespace) {
    return podsIn(reading, namespace).reduce((sum, pod) => ({ cores: sum.cores + pod.cores, memory: sum.memory + pod.memory, node: pod.node }), { cores: 0, memory: 0, node: '' });
  }

  function placeOf(what) {
    return what.namespace || (what.workspace ? `dev-${ what.workspace }${ what.kind === 'tool' ? `-${ what.tool }` : '' }` : '');
  }

  const startKey = (start) => [start.kind, start.workspace, start.tool, start.conversation || '', start.at].join(':');

  /** What a start uses, over what its workspace used before it. */
  function usedBy(start, reading) {
    const { cores, memory, node } = useOf(reading, placeOf(start));

    return { cores: Math.max(0, cores - (start.base?.cores || 0)), memory: Math.max(0, memory - (start.base?.memory || 0)), node };
  }

  /**
   * One look at what was started lately. What was stopped or paused since is still to come no more, or pausing it would
   * make no room until its time is up; and neither is what a start has come to already, though it uses less by now.
   */
  function seeStarts(reading) {
    const starts = store.get()?.starts || [];
    const placed = new Set(places().map((place) => place.namespace));

    for (const start of starts) {
      const use = usedBy(start, reading);
      const was = seen.get(startKey(start)) || {
        node: '', since: 0, placed: false, left: false, cores: 0, memory: 0,
      };
      const next = { ...was, placed: was.placed || placed.has(placeOf(start)) };

      if (use.node) {
        Object.assign(next, { node: use.node, since: was.since || reading.at, left: false });
        if (reading.at - next.since >= CAPACITY_SEEN_MS) {
          Object.assign(next, { cores: Math.max(was.cores, use.cores), memory: Math.max(was.memory, use.memory) });
        }
      } else if (was.node) {
        // Gone, and not only unread: its node's kubelet has just named every pod there.
        next.left = reading.nodes.some((node) => node.name === was.node && node.read === 'kubelet');
      }
      // A tool that is stopped loses its namespace, which is known at once and before its pod was ever seen.
      next.left = next.left || (start.kind === 'tool' && was.placed && !placed.has(placeOf(start)));
      seen.set(startKey(start), next);
    }
    const kept = new Set(starts.map(startKey));

    [...seen.keys()].filter((key) => !kept.has(key)).forEach((key) => seen.delete(key));
  }

  /** What was started lately on a node and has not been stopped since, each with the most it was seen to use. */
  function startsOn(node, reading, fresh) {
    return (store.get()?.starts || []).filter((start) => !gone(start) && !seen.get(startKey(start))?.left).map((start) => {
      const use = usedBy(start, reading);
      const most = seen.get(startKey(start));

      return {
        ...start,
        node:   use.node || fresh,
        cores:  Math.max(use.cores, most?.cores || 0),
        memory: Math.max(use.memory, most?.memory || 0),
        ...(start.kind === 'tool' && slowed.has(placeOf(start)) ? { limit: slowed.get(placeOf(start)).limit } : {}),
      };
    }).filter((start) => start.node === node);
  }

  function oursOn(node, reading) {
    return places().map((place) => useOf(reading, place.namespace)).filter((use) => use.node === node)
      .reduce((sum, use) => ({ cores: sum.cores + use.cores, memory: sum.memory + use.memory }), { cores: 0, memory: 0 });
  }

  /** The level of the node a namespace's pod is on, or of the one new work goes to. */
  function judge(namespace = '') {
    const reading = reader.last();
    const fresh = reading ? capacityNodeForNew(reading.nodes) || reading.nodes[0] : null;
    const at = reading && namespace ? useOf(reading, namespace).node : '';
    const node = reading?.nodes.find((n) => n.name === at) || (at ? null : fresh);

    if (!node) {
      return {
        level: 'ok', effective: 'ok', reason: '', since: 0, node: null, coming: { cores: 0, memory: 0, count: 0 }, note: CAPACITY_BLIND_NOTE,
      };
    }

    return { ...judgeNode(node, reading, fresh.name), note: '' };
  }

  function judgeNode(node, reading, fresh) {
    const set = settings();
    const starts = startsOn(node.name, reading, fresh);
    const coming = capacityComing(starts, node, set, now());
    const said = capacityLevel(node, coming, set, levels.get(node.name) || null, now());

    levels.set(node.name, said);

    return {
      ...said, node, coming, short: capacityShort(node, coming, set, said), passed: starts.filter((s) => s.past && now() - s.at < CAPACITY_AGENT_COMING_MS).length, effective: capacityEffective(said.level, {
        settings: set, ours: reading.pods.size ? oursOn(node.name, reading) : null, coming: coming.count, reason: said.reason,
      }),
    };
  }

  /** The setups cloning or installing now, and those let go a moment ago, whose records do not say so yet. */
  function settingUp() {
    const names = new Set(setups().filter((s) => s.settingUp).map((s) => s.name));

    for (const [name, at] of letGo) {
      if (now() - at < CAPACITY_LET_GO_MS) {
        names.add(name);
      } else {
        letGo.delete(name);
      }
    }

    return names.size;
  }

  /** The line as it stands: every entry with its place, what it waits for and whether it may start. */
  function lineNow(entries = store.get()?.entries || []) {
    const doc = store.get() || capacityEmpty();
    const judged = new Map();
    const at = (entry) => {
      const where = entry.kind === 'workspace' || entry.kind === 'run' ? '' : `dev-${ entry.workspace }`;

      if (!judged.has(where)) {
        judged.set(where, judge(where));
      }

      return judged.get(where);
    };
    const told = capacityOrder(entries, doc.served, now()).map((entry) => {
      const { effective, node, short = false, passed = 0 } = at(entry);

      // Kept by an earlier dev-api, `ok` waited for a Rancher that was not even busy.
      return {
        ...entry, needs: entry.needs === 'ok' ? 'busy' : entry.needs, level: effective, node: node?.name || '', short, passes: CAPACITY_PASSES - passed,
      };
    });

    return capacityLine(told, { settingUp: settingUp(), most: settings().setupsAtOnce });
  }

  // -- The guard

  /** What one waiting thing looks like to `who`: `{ names, admin, ownerName }`. */
  function view(at, who = {}) {
    const { entry } = at;
    const here = judge(entry.kind === 'workspace' || entry.kind === 'run' ? '' : `dev-${ entry.workspace }`);
    const mine = !!who.names?.has(entry.owner);
    const words = { level: entry.level || here.effective, most: settings().setupsAtOnce };
    const what = called(entry);
    const about = (entry.workspace && titles(entry.workspace).about) || '';

    return {
      id:           entry.id,
      kind:         entry.kind,
      what,
      about:        [about, identityQuoted(about)].some((said) => what.endsWith(said)) ? '' : about,
      workspace:    entry.workspace,
      tool:         entry.tool,
      conversation: entry.conversation,
      automation:   entry.automation,
      run:          entry.run,
      place:        at.place,
      of:           at.of,
      for:          at.for,
      level:        words.level,
      reason:       words.level === 'ok' ? '' : here.reason,
      since:        new Date(entry.at).toISOString(),
      late:         now() - entry.at >= CAPACITY_LATE_MS,
      from:         entry.from,
      mine,
      owner:        mine ? '' : who.ownerName?.(entry.owner) || '',
      mayStartNow:  capacityMayStart(at, { level: words.level, mine, admin: who.admin }),
      mayTakeOut:   mine || !!who.admin,
      text:         capacityText(at, words),
      ...(entry.wake ? { wake: true } : {}),
    };
  }

  /** The waiting entry under `key`, as `who` sees it, or null. */
  function waiting(key, who = {}) {
    const at = lineNow().find((l) => l.entry.key === key);

    return at ? view(at, who) : null;
  }

  /**
   * What a workspace itself waits as - being set up, started, or for its agent; null for none. Never a tool of it, nor a
   * chat of it that is kept a message: the workspace runs, and waits for nothing.
   */
  function lineOf(workspace, who = {}) {
    const at = lineNow().find((l) => l.entry.workspace === workspace && l.entry.kind !== 'tool' && !l.entry.wake);

    return at ? view(at, who) : null;
  }

  /** What waits that `who` may see: their own, or all of it to an administrator. */
  function linesOf(who) {
    return lineFor(who).line;
  }

  /** The waiting tools `who` may see, for a listing that goes by what already runs. */
  function toolsOf(who) {
    return linesOf(who).filter((line) => line.kind === 'tool');
  }

  /** Whether an entry is still waiting or being started: a run that says it waits and has none was lost, and starts. */
  function has(id) {
    const doc = store.get();

    return !doc || [...doc.entries, ...doc.going].some((e) => e.id === id);
  }

  function startOf(entry) {
    const reading = reader.last();
    const base = entry.kind !== 'agent' || !reading ? { cores: 0, memory: 0 } : useOf(reading, placeOf({ workspace: entry.workspace }));

    return {
      id: entry.id || '', kind: entry.kind, tool: entry.tool, workspace: entry.workspace, namespace: entry.namespace || '', conversation: entry.conversation || '', at: now(), base: { cores: base.cores, memory: base.memory },
    };
  }

  /** `past`: a person's conversation, let past a full machine. */
  function countStart(doc, entry, past = false) {
    // Started again, it comes to its cost once: only of agents and runs may one place have several.
    const again = (s) => s.kind === entry.kind && !['agent', 'run'].includes(s.kind) && placeOf(s) === placeOf(entry);

    // A setup slower than its time is kept until it ends, which is when its agent's start is noted.
    doc.starts = doc.starts.filter((s) => !again(s) && (capacityStillComing(s, now()) || (s.kind === 'workspace' && !s.over)));
    doc.starts.push({ ...startOf(entry), ...(past ? { past } : {}) });
  }

  function noteStart(doc, entry, past = false) {
    if (entry.kind === 'workspace') {
      letGo.set(entry.workspace, now());
    }
    countStart(doc, entry, past);
    doc.served = { ...Object.fromEntries(Object.entries(doc.served).filter(([, at]) => now() - at < CAPACITY_SERVED_MS)), [entry.owner]: now() };
  }

  /**
   * Agents that came to life, `[{ conversation, workspace, run }]`. One nobody weighed, as for a person's own message,
   * costs what any other does, so it counts from here. One that was weighed is counted already: by itself, by its
   * workspace's setup, or, for `run`, as an automation's.
   */
  async function woke(agents) {
    await inTurn(async() => {
      const doc = holder() ? store.get() || await store.load() : null;
      const counted = (a) => doc.starts.some((s) => capacityStillComing(s, now()) && (
        s.conversation ? s.conversation === a.conversation : (s.kind === 'run' ? !!a.run : !!a.workspace && s.workspace === a.workspace && ['workspace', 'agent'].includes(s.kind))
      ));
      const fresh = doc ? agents.filter((a) => !counted(a)) : [];

      if (fresh.length) {
        await store.change((next) => fresh.forEach((a) => countStart(next, { kind: 'agent', workspace: a.workspace || '', conversation: a.conversation })));
      }
    });
  }

  /** The guard was passed on somebody's word while it said no: whose, and what the machine was at, for whoever asks later. */
  function pastFull(entry, who) {
    const { node, coming } = judge(entry.workspace && !['workspace', 'run'].includes(entry.kind) ? `dev-${ entry.workspace }` : '');

    log(`started now though this Rancher is full: ${ entry.key } (${ entry.kind }), by ${ who.by || 'somebody unknown' }, with ${ Math.round(10 * (node?.used || 0)) / 10 } of ${ node?.cores || 0 } cores in use, ${ Math.round(10 * coming.cores) / 10 } more to come and ${ store.get()?.entries.length || 0 } in line`);
  }

  /**
   * Ask to start something: null when it may go ahead now, else the entry it waits as.
   *
   * Never an error: whatever goes wrong here, it goes ahead. Asking again for what waits answers the same entry.
   *
   * @param ask `{ kind, workspace, tool, namespace, conversation, automation, run, what, owner, from, body, room, front, wake }`,
   *   `wake` for a chat that has run and is sent a message while its agent rests.
   * @param who Whom the answer is for, and `by`, the id of whoever asks.
   */
  async function admit(ask, who = {}) {
    const key = [ask.kind, ask.workspace, ask.tool, ask.conversation, ask.run].map((part) => part || '').join(':');

    if (starting.has(key)) {
      return null;
    }
    try {
      return await inTurn(() => admitNow(key, ask, who));
    } catch (e) {
      log(`${ key } could not be weighed, so it starts: ${ e?.message || e }`);

      return null;
    }
  }

  async function admitNow(key, ask, who) {
    const doc = store.get() || await store.load();
    const was = doc.entries.find((e) => e.key === key);
    const { effective } = judge(ask.kind === 'workspace' || ask.kind === 'run' ? '' : `dev-${ ask.workspace }`);
    const mode = capacityAsk(ask.room, { level: effective, admin: who.admin });
    const body = capacityKeptBody(ask.body);

    if (!was && !body) {
      await store.change((next) => noteStart(next, ask));

      return null;
    }
    const entry = {
      ...(was || {
        id:           `q-${ newId() }`,
        key,
        kind:         ask.kind,
        what:         String(ask.what || ask.workspace || '').slice(0, 200),
        workspace:    ask.workspace || '',
        tool:         ask.tool || '',
        namespace:    ask.namespace || '',
        conversation: ask.conversation || '',
        automation:   ask.automation || '',
        run:          ask.run || '',
        owner:        ask.owner || '',
        from:         ask.from || 'page',
        // Never the same as another's: thirteen presses in one millisecond still keep the order they came in.
        at:           Math.max(now(), ...doc.entries.map((e) => e.at + 1)),
        front:        0,
        forced:       false,
        needs:        mode.needs,
        roomed:       false,
        tries:        0,
        body,
        ...(ask.wake ? { wake: true } : {}),
      }),
      ...(mode.forced ? { forced: true, needs: mode.needs } : {}),
      // Asked for again by the person, it is theirs, whoever asked first.
      ...(ask.from === 'page' ? { from: 'page' } : {}),
    };

    if (mode.forced && effective === 'full') {
      pastFull(entry, who);
    }
    if ((mode.forced || ask.front) && !entry.front) {
      entry.front = now();
    }
    const at = lineNow([...doc.entries.filter((e) => e.key !== key), entry]).find((l) => l.entry.key === key);

    entry.roomed = entry.roomed || (!at.go && at.for === 'room');
    await store.change((next) => {
      next.entries = next.entries.filter((e) => e.key !== key);
      if (at.go) {
        noteStart(next, entry, at.past);
      } else {
        next.entries.push(entry);
      }
    });
    moved(entry);

    return at.go ? null : view(at, who);
  }

  /** The level a paused workspace that is only being opened is told, or null when it may start. */
  function held(workspace, who = {}) {
    const here = judge(`dev-${ workspace }`);

    return here.effective === 'ok' ? null : { level: here.effective, reason: here.reason, mayStartNow: here.effective === 'busy' || !!who.admin };
  }

  // -- The line's work

  const toldStill = (e) => now() - e.at < (e.how === 'failed' ? CAPACITY_FAILED_MS : CAPACITY_ENDED_MS);

  async function end(entry, how, why = '') {
    await store.change((doc) => {
      doc.going = doc.going.filter((e) => e.id !== entry.id);
      doc.entries = doc.entries.filter((e) => e.id !== entry.id);
      // A chat that was sent a message has its answer to show for it. When its agent would not start, or somebody took it
      // out, it says why the message still waits.
      if (entry.wake && !['failed', 'taken-out'].includes(how)) {
        return;
      }
      doc.ended = [...doc.ended.filter((e) => toldStill(e) && e.id !== entry.id).slice(1 - CAPACITY_ENDED_MOST), {
        id: entry.id, kind: entry.kind, ...(entry.wake ? { wake: true } : {}), what: entry.what, workspace: entry.workspace, tool: entry.tool, conversation: entry.conversation, automation: entry.automation, run: entry.run, owner: entry.owner, how, by: how === 'started' ? (entry.forced ? 'person' : (entry.roomed ? 'room' : 'turn')) : '', why: String(why).slice(0, 300), at: now(), asked: entry.at,
      }];
    });
    moved(entry);
  }

  async function run(entry) {
    starting.add(entry.key);
    try {
      await begin[entry.kind](entry);
      await end(entry, 'started');
    } catch (e) {
      const refused = e?.status >= 400 && e.status < 500;
      // The apiserver's own 5xx, as dev-api words it, or none at all.
      const silent = !refused && (/\b5\d\d from \/apis?\//.test(e?.message) || e?.name === 'TimeoutError');
      const silentAt = silent ? entry.silentAt || now() : 0;

      log(`${ entry.key } did not start from the line: ${ e?.message || e }`);
      // Nothing of it is still to come: counted on, a start that keeps failing would hold everybody else back.
      await store.change((doc) => {
        doc.starts = doc.starts.filter((s) => !s.id || s.id !== entry.id);
      }).catch(() => {});
      if (silent ? now() - silentAt >= CAPACITY_UNANSWERED_MS : refused || entry.tries + 1 >= CAPACITY_TRIES) {
        await end(entry, 'failed', silent ? 'Rancher did not answer. Start it again.' : e?.message || e).catch(() => {});
      } else {
        await store.change((doc) => {
          doc.going = doc.going.filter((g) => g.id !== entry.id);
          doc.entries.push({
            ...entry, tries: entry.tries + (silent ? 0 : 1), silentAt, front: entry.front || now(), notBefore: now() + CAPACITY_RETRY_MS,
          });
        }).catch(() => {});
        moved(entry);
      }
    } finally {
      starting.delete(entry.key);
    }
  }

  /** What the setups know that the line does not: one held with no entry, as after the line was lost, is put back. */
  async function mend() {
    const doc = store.get();

    for (const setup of setups()) {
      if (setup.inLine && ![...doc.entries, ...doc.going].some((e) => e.key.startsWith(`workspace:${ setup.name }:`) || (e.workspace === setup.name && e.id === setup.inLine))) {
        const line = await admit({
          kind: 'workspace', workspace: setup.name, what: setup.title || setup.name, owner: setup.owner, from: 'page',
        });

        if (!line) {
          await begin.workspace({ workspace: setup.name }).catch(() => {});
        }
      }
    }
    // One that failed uses nothing more. Counted on, its Retry would wait for the room its first try was given.
    const failed = new Set(setups().filter((x) => x.failed).map((x) => x.name));

    if (doc.starts.some((s) => s.kind === 'workspace' && failed.has(s.workspace))) {
      await store.change((next) => {
        next.starts = next.starts.filter((s) => s.kind !== 'workspace' || !failed.has(s.workspace));
      });
    }
    // One that ended uses nothing more either: its agent starts, which costs its own. Just let go, its record may not say so yet.
    const ended = (s) => s.kind === 'workspace' && !s.over && !failed.has(s.workspace) && now() - s.at >= CAPACITY_LET_GO_MS &&
      !setups().some((x) => x.name === s.workspace && (x.settingUp || x.underway || x.inLine));

    if (doc.starts.some(ended)) {
      await store.change((next) => {
        const counted = (workspace) => next.starts.some((s) => s.kind === 'agent' && s.workspace === workspace && capacityStillComing(s, now()));
        const agents = new Set(next.starts.filter((s) => ended(s) && !gone(s) && !seen.get(startKey(s))?.left).map((s) => s.workspace).filter((workspace) => !counted(workspace)));

        next.starts = [...next.starts.filter((s) => !ended(s)), ...[...agents].map((workspace) => startOf({ kind: 'agent', workspace }))];
      });
    }
  }

  /** An entry out of the line and into what is being started; `counts` unless its agent runs and has been counted. */
  async function taken(entry, { counts = true, past = false } = {}) {
    starting.add(entry.key);
    try {
      await store.change((doc) => {
        doc.entries = doc.entries.filter((e) => e.id !== entry.id);
        doc.going.push(entry);
        if (counts) {
          noteStart(doc, entry, past);
        }
      });
    } catch (e) {
      starting.delete(entry.key);
      throw e;
    }

    return entry;
  }

  let ticking = false;

  /** One look at the line, by the holder: start what there is room for, oldest promise first. */
  async function tick() {
    if (!holder()) {
      wasHolder = false;

      return;
    }
    if (ticking) {
      return;
    }
    ticking = true;
    try {
      if (!wasHolder) {
        // What another process wrote while it held the Lease.
        await store.load();
        wasHolder = true;
      }
      for (const entry of store.get().entries.filter((e) => gone(e))) {
        await store.change((doc) => {
          doc.entries = doc.entries.filter((e) => e.id !== entry.id);
        });
        moved(entry);
      }
      await mend();
      // One that joined for its turn and then met a full machine did wait for room, which is what the bell tells of.
      const roomed = new Set(lineNow().filter((l) => l.for === 'room' && !l.go && !l.entry.roomed).map((l) => l.entry.id));

      if (roomed.size) {
        await store.change((doc) => {
          doc.entries.filter((e) => roomed.has(e.id)).forEach((e) => {
            e.roomed = true;
          });
        });
      }
      // Begun by a process that stopped in the middle: every start here can be made twice.
      for (const entry of store.get().going.filter((e) => !starting.has(e.key))) {
        run(entry);
      }
      // A chat whose person woke it needs no room any more: its message goes to the agent that runs.
      const may = store.get().entries.filter((e) => e.wake && now() - e.at >= CAPACITY_UP_MS && !(e.notBefore > now()));
      const awake = await Promise.all(may.map(up));

      for (const { id } of may.filter((e, i) => awake[i])) {
        const entry = await inTurn(async() => {
          const kept = store.get().entries.find((e) => e.id === id);

          return kept && taken(kept, { counts: false });
        });

        entry && run(entry);
      }
      for (let i = 0; i < CAPACITY_STARTS; i++) {
        const entry = await inTurn(async() => {
          const next = lineNow(store.get().entries.filter((e) => !(e.notBefore > now()))).find((l) => l.go);

          if (!next) {
            return null;
          }
          const { level: _level, node: _node, short: _short, passes: _passes, ...kept } = next.entry;

          return taken(kept, { past: next.past });
        });

        if (!entry) {
          break;
        }
        const begun = run(entry);

        if (entry.kind === 'workspace') {
          // Letting a setup go on is quick, and the next look has to count it among those being set up.
          await begun;
        }
      }
    } finally {
      ticking = false;
    }
  }

  /** `POST /capacity/line`. */
  async function act(body, who) {
    const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(String))].slice(0, 200);
    const done = [];
    const refused = [];

    if (!['start', 'take-out'].includes(body?.do) || !ids.length) {
      throw Object.assign(new Error('Send {"do": "start" or "take-out", "ids": [...]}.'), { status: 400 });
    }
    await inTurn(async() => {
      await store.load();
      for (const id of ids) {
        const at = lineNow().find((l) => l.entry.id === id);

        if (!at) {
          done.push(id);
          continue;
        }
        const { entry } = at;

        if (!who.names?.has(entry.owner) && !who.admin) {
          refused.push({ id, why: 'It is not yours.' });
        } else if (body.do === 'take-out') {
          await dropped(entry);
          await end(entry, 'taken-out');
          done.push(id);
        } else if (entry.level === 'full' && !who.admin) {
          refused.push({ id, why: 'This Rancher is full, so only an administrator starts it now.' });
        } else {
          if (entry.level === 'full') {
            pastFull(entry, who);
          }
          await store.change((doc) => {
            for (const e of doc.entries.filter((x) => x.id === id)) {
              Object.assign(e, {
                forced: true, needs: 'full', front: now() - 1, notBefore: 0,
              });
            }
          });
          done.push(id);
        }
      }
    });
    await tick();
    moved(null);

    return { done, refused, line: lineFor(who).line };
  }

  /** Take what waits under a workspace, or one tool of it, out of the line: it was stopped, paused or deleted. */
  async function leave(match) {
    const entries = (store.get()?.entries || []).filter(match);

    for (const entry of entries) {
      await dropped(entry);
      await end(entry, entry.wake ? 'left' : 'taken-out');
    }

    return entries.length;
  }

  // -- The governor

  async function resizes() {
    if (!support || now() - support.at > CAPACITY_SUPPORT_MS) {
      const list = await k8s('/api/v1');

      support = { at: now(), can: (list.resources || []).some((r) => r.name === 'pods/resize') };
    }

    return support.can;
  }

  const templates = new Map();

  /** The containers of a namespace's Deployment, kept a minute: it is asked for at every look while the machine is full. */
  async function templateOf(namespace) {
    const kept = templates.get(namespace);

    if (kept && now() - kept.at < CAPACITY_TEMPLATE_MS) {
      return kept.containers;
    }
    const containers = (await deployment(namespace))?.spec?.template?.spec?.containers || null;

    templates.set(namespace, { at: now(), containers });

    return containers;
  }

  async function containersOn(node, reading) {
    const own = new Map(places().map((place) => [place.namespace, place.tool]));
    const lists = await Promise.all(['dev.rancher.io/workspace', 'dev.rancher.io/tool'].map((label) => k8s(`/api/v1/pods?labelSelector=${ encodeURIComponent(label) }`)));
    const seen = new Set();
    const out = [];

    for (const pod of lists.flatMap((list) => list.items || [])) {
      const { namespace, name, uid } = pod.metadata;

      if (seen.has(uid) || pod.spec?.nodeName !== node.name || !own.has(namespace) || !name.startsWith(`${ namespace }-`)) {
        continue;
      }
      seen.add(uid);
      if (pod.metadata.deletionTimestamp || pod.status?.phase !== 'Running' || pod.status?.qosClass === 'BestEffort') {
        continue;
      }
      const template = await templateOf(namespace);

      for (const container of pod.spec.containers || []) {
        const from = template?.find((c) => c.name === container.name);

        // Without its template there is no limit to go back to, so it is left as it is.
        if (from) {
          const at = capacityOursAt(pod, container.name);

          out.push({
            key:       `${ uid }/${ container.name }`,
            uid,
            namespace,
            pod:       name,
            container: container.name,
            tool:      own.get(namespace),
            template:  capacityCores(from.resources?.limits?.cpu),
            request:   capacityCores(container.resources?.requests?.cpu) || 0,
            limit:     capacityCores(container.resources?.limits?.cpu),
            ours:      at !== null,
            wroteAt:   Math.max(at || 0, written.get(uid) || 0),
            use:       reading.pods.get(`${ namespace }/${ name }`)?.containers?.[container.name] || 0,
          });
        }
      }
    }

    return out;
  }

  /** Whether somebody waits for a node's processor, or was just let past it while it is full: what the governor makes room for. */
  function wantedOn(node, reading) {
    const fresh = capacityNodeForNew(reading.nodes) || reading.nodes[0];

    return judgeNode(node, reading, fresh.name).passed > 0 ||
      lineNow().some(({ entry, go, for: what }) => what === 'room' && !go && entry.node === node.name && !entry.short);
  }

  /** One look by the governor: read who is slowed from the pods themselves, and write what has to change. */
  async function govern() {
    const reading = reader.last();

    if (!holder() || !reading?.pods.size) {
      governed = governed && holder();

      return;
    }
    const set = settings();
    const { slow = false, ms = 0 } = reader.api() || {};

    if (slow !== slowSaid) {
      slowSaid = slow;
      log(slow ? `Kubernetes took ${ ms } ms to answer, the second time in a row: what is busy goes to its floor` : 'Kubernetes answers quickly again: limits go back in steps');
    }
    if (!await resizes()) {
      slowed.clear();

      return;
    }
    for (const node of reading.nodes) {
      const mine = [...slowed.values()].some((s) => s.node === node.name);
      const wanted = wantedOn(node, reading);

      if (wanted) {
        wantedAt.set(node.name, now());
      }

      // On a machine with room and nobody slowed there is nothing to do; the first look has to find that out.
      if (governed && !mine && !wanted && (set.governor === 'off' || node.used / node.cores < (slow ? 0.5 : 0.75))) {
        continue;
      }
      const containers = await containersOn(node, reading);
      const changes = capacityGovern(node, containers, set, { slow, wanted, lately: now() - (wantedAt.get(node.name) || 0) < CAPACITY_ROOM_MS });
      const limits = new Map(containers.map((c) => [c.key, c.ours ? c.limit : null]));
      const pods = new Map();

      for (const change of changes) {
        const c = containers.find((x) => x.key === change.key);

        if ((slow || now() - c.wroteAt >= CAPACITY_WRITE_MS) && !(refused.get(c.namespace) > now())) {
          pods.set(c.uid, [...(pods.get(c.uid) || []), { ...change, c }]);
        }
      }
      const write = async([uid, some]) => {
        const { namespace, pod } = some[0].c;

        try {
          await k8s(`/api/v1/namespaces/${ namespace }/pods/${ pod }/resize?fieldManager=${ CAPACITY_MANAGER }`, {
            method:  'PATCH',
            headers: { 'content-type': 'application/strategic-merge-patch+json' },
            body:    JSON.stringify({ spec: { containers: some.map(({ c, limit }) => ({ name: c.container, resources: { limits: { cpu: capacityQuantity(limit) } } })) } }),
          });
          written.set(uid, now());
          some.forEach(({ key, limit, back }) => limits.set(key, back ? null : limit));
          log(`${ namespace } ${ some.map(({ c, limit, back }) => `${ c.container } ${ back ? 'back at' : 'held at' } ${ capacityQuantity(limit) }`).join(', ') }`);
        } catch (e) {
          written.set(uid, now());
          log(`${ namespace } could not be resized: ${ e?.message || e }`);
          if (e?.status === 403) {
            refused.set(namespace, now() + CAPACITY_REFUSED_MS);
          }
        }
      };
      const writes = [...pods];

      while (writes.length) {
        await Promise.all(writes.splice(0, CAPACITY_WRITES).map(write));
      }
      const low = new Map();

      for (const c of containers) {
        const limit = limits.get(c.key);

        if (limit !== null && limit !== undefined && limit < (c.template ?? node.cores)) {
          low.set(c.namespace, {
            node:  node.name,
            since: slowed.get(c.namespace)?.since || c.wroteAt || now(),
            limit: containers.filter((x) => x.namespace === c.namespace).reduce((sum, x) => sum + (limits.get(x.key) ?? x.limit ?? Infinity), 0),
          });
        }
      }
      for (const [namespace, s] of slowed) {
        if (s.node === node.name && !low.has(namespace)) {
          slowed.delete(namespace);
        }
      }
      for (const [namespace, s] of low) {
        slowed.set(namespace, s);
      }
    }
    for (const [namespace, kept] of templates) {
      if (now() - kept.at > CAPACITY_SUPPORT_MS) {
        templates.delete(namespace);
      }
    }
    for (const [namespace, until] of refused) {
      if (now() > until) {
        refused.delete(namespace);
      }
    }
    for (const uid of written.keys()) {
      if (now() - written.get(uid) > CAPACITY_SUPPORT_MS) {
        written.delete(uid);
      }
    }
    governed = true;
  }

  let looking = false;

  /** Read the machine, then govern: the loop's body, which throws nothing and never runs twice at once. */
  async function look() {
    if (looking) {
      return;
    }
    looking = true;
    try {
      if (!store.get()) {
        await store.load();
      }
      await reader.read();
      if (reader.last()) {
        seeStarts(reader.last());
      }
      await govern();
    } catch (e) {
      log(`a look at the machine failed: ${ e?.message || e }`);
    } finally {
      looking = false;
    }
    moved(null);
  }

  // -- The answers

  function lineFor(who) {
    const all = lineNow();
    const seen = who.admin ? all : all.filter((at) => who.names?.has(at.entry.owner));

    return { line: seen.map((at) => view(at, who)), ahead: all.length - seen.length };
  }

  /** How much is in use of the cores workspaces may use, 1 at most, so that a full Rancher reads as full. */
  const roomShare = (node) => Math.min(1, node.used / (node.cores - capacityReserve(node.cores, settings())));
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

  /** What a workspace is doing, with its tools; `unread` when its pods could not be measured. */
  function doingOf(workspace, reading, own) {
    const mainKey = `dev-${ workspace }`;
    const main = reading ? podsIn(reading, mainKey)[0] : null;
    const at = main ? reader.quiet(`${ main.namespace }/${ main.name }`) : null;
    const tools = own.filter((place) => place.tool).map((place) => {
      const pod = reading ? podsIn(reading, place.namespace)[0] : null;
      const last = pod ? reader.quiet(`${ pod.namespace }/${ pod.name }`)?.server : 0;
      const idle = !!last && now() - last >= CAPACITY_QUIET_MS;

      return {
        kind: place.tool, own: place.own, label: place.label, idle, since: idle ? iso(last) : place.since || '',
      };
    });
    const doing = capacityDoing({
      cores: main?.cores || 0, frozen: !!main?.frozen, commandSince: iso(at?.busy), agents: agents(workspace), tools,
    });

    return { doing, ask: capacityAsksFirst(doing), idleSince: doing.length ? '' : iso(at?.idle), unread: !reading };
  }

  /** A workspace's owner, its collaborators and an administrator; a tool that belongs to no workspace is its owner's alone. */
  function mayPause(owner, workspace, who) {
    return !!(who.names?.has(owner) || (workspace && (who.admin || ['owner', 'collaborator'].includes(who.role?.(workspace)))));
  }

  /** `GET /workspaces/<name>/pause`: what pausing it loses, before anybody presses. `tool`, one of the caller's own that has no workspace. */
  function pauseLook(workspace, who, tool = '') {
    if (tool) {
      const place = places().find((p) => !p.workspace && p.tool === tool && who.names?.has(p.owner));

      return {
        name: workspace, tool, doing: place ? [{ kind: 'own-tool', since: place.since || '', what: place.label || tool, tool }] : [], ask: !!place, idleSince: '', mayPause: !!place, needsReason: false,
      };
    }
    const own = places().filter((place) => place.workspace === workspace);
    const owner = own.find((place) => !place.tool)?.owner || '';
    const { unread, ...said } = doingOf(workspace, reader.last(), own);

    return {
      name: workspace, what: titleOf(workspace), ...said, ask: unread || said.ask, ...(unread ? { unread: true } : {}), mayPause: mayPause(owner, workspace, who), needsReason: !!who.admin && !who.names?.has(owner) && !!owner,
    };
  }

  function usersFor(who, here, reading) {
    const byMemory = here.reason === 'memory';
    const by = (use) => (byMemory ? use.memory : use.cores);
    const rows = new Map();

    for (const place of places()) {
      const use = useOf(reading, place.namespace);

      if (use.node === here.node.name) {
        const key = place.workspace || place.namespace;
        const row = rows.get(key) || {
          workspace: place.workspace, tool: place.workspace ? '' : place.tool, owner: place.owner, label: place.label, since: place.since, cores: 0, memory: 0,
        };

        rows.set(key, { ...row, cores: row.cores + use.cores, memory: row.memory + use.memory });
      }
    }
    const ours = [...rows.values()].reduce((sum, row) => sum + by(row), 0);
    const used = byMemory ? here.node.memoryUsed : here.node.used;
    const bar = byMemory ? here.node.memoryUsed / here.node.memory : roomShare(here.node);
    // A part of the bar over them, cut as it is at a full Rancher, and rounded down: added up they are never more than it.
    const share = (amount) => Math.floor(100 * bar * amount / (Math.max(used, ours) || 1));
    const seen = [];
    const others = { count: 0, cores: 0, memory: 0 };

    for (const row of rows.values()) {
      const mine = !!who.names?.has(row.owner);

      if (mine || who.admin || (row.workspace && ['owner', 'collaborator', 'viewer'].includes(who.role?.(row.workspace)))) {
        seen.push({ ...row, mine });
      } else {
        others.count += 1;
        others.cores += row.cores;
        others.memory += row.memory;
      }
    }
    const all = places();
    const doingIn = ({ workspace, tool, label, since }) => (workspace ? doingOf(workspace, reading, all.filter((p) => p.workspace === workspace)) : {
      doing: [{ kind: 'own-tool', since: since || '', what: label || tool, tool }], ask: true, idleSince: '',
    });
    const largest = (a, b) => by(b) - by(a);
    const idleFrom = (row) => (row.doing.length ? Infinity : Date.parse(row.idleSince) || Number.MAX_SAFE_INTEGER);
    const told = (some) => some.map((row) => ({ ...row, ...doingIn(row) }));
    const longestIdle = (a, b) => idleFrom(a) - idleFrom(b) || largest(a, b);
    const using = (row) => share(by(row)) > 0;
    // What uses nothing is the best to pause when pods run out, and when a start finds no room on a Rancher that is not
    // busy: what is promised to it is in the way.
    const listed = (here.reason === 'pods' ? told(seen).sort(longestIdle) : [
      ...told(seen.filter(using).sort(largest)), ...(here.effective === 'ok' ? told(seen.filter((row) => !using(row))).sort(longestIdle) : []),
    ]).slice(0, CAPACITY_USERS);

    return {
      users: listed.map(({ mine, owner, label, since, unread, doing, ask, idleSince, ...row }) => ({
        ...row,
        what:        row.workspace ? titleOf(row.workspace) : label || row.tool,
        share:       share(by(row)),
        cores:       Math.round(row.cores * 10) / 10,
        ask,
        doing,
        idleSince,
        mine,
        owner:       mine ? '' : who.ownerName?.(owner) || '',
        mayPause:    mayPause(owner, row.workspace, who),
        needsReason: !mine && !!who.admin && !!owner && !!row.workspace,
      })),
      others: others.count ? { count: others.count, share: share(by(others)) } : null,
      rest:   { share: share(Math.max(0, used - ours)) },
    };
  }

  /** `GET /capacity`, as `who` may see it: `{ names, admin, role(workspace), ownerName(owner), many }`. */
  async function answer(who) {
    if (!store.get() || !holder()) {
      await store.load().catch(() => {});
    }
    const reading = reader.last() || await reader.read().catch(() => null);
    const here = judge();
    const measured = (node, coming, level) => ({
      name:      node.name,
      level:     level.effective || level.level,
      reason:    level.reason,
      processor: {
        used: Math.round(node.used * 10) / 10, of: node.cores, reserve: Math.round(10 * capacityReserve(node.cores, settings())) / 10, share: Math.round(100 * roomShare(node)), coming: Math.round(coming.cores * 10) / 10,
      },
      memory: {
        used: node.memoryUsed, of: node.memory, share: node.memory ? Math.round(100 * node.memoryUsed / node.memory) : 0, coming: Math.round(coming.memory),
      },
      pods: { used: node.pods, of: node.podsOf },
    });
    const { line, ahead } = lineFor(who);
    const doc = store.get() || capacityEmpty();
    const base = {
      level:     here.effective,
      since:     iso(here.since),
      reason:    here.effective === 'ok' ? '' : here.reason,
      note:      here.note,
      line,
      ahead,
      settingUp: { now: settingUp(), most: settings().setupsAtOnce },
      ended:     doc.ended.filter((e) => toldStill(e) && (who.admin || who.names?.has(e.owner))).map(({ owner, asked, ...e }) => ({ ...e, what: called(e), mine: !!who.names?.has(owner), at: iso(e.at), waited: Math.round((e.at - asked) / 1000) })),
      slowed:    places().filter((place) => slowed.has(place.namespace) && (who.admin || who.names?.has(place.owner) || (place.workspace && who.role?.(place.workspace) && who.role(place.workspace) !== 'none')))
        .map((place) => ({ workspace: place.workspace, tool: place.tool, since: iso(slowed.get(place.namespace).since) })),
      people:    who.many ? 'many' : 'one',
      checkedAt: iso(now()),
    };

    if (!here.node || !reading) {
      return {
        ...base, processor: null, memory: null, nodes: [], users: [], others: null, rest: null,
      };
    }
    const { processor, memory } = measured(here.node, here.coming, here);
    const fresh = here.node.name;

    return {
      ...base,
      processor,
      memory,
      nodes: reading.nodes.map((node) => {
        const at = node.name === fresh ? here : judgeNode(node, reading, fresh);

        return measured(node, at.coming, at);
      }),
      ...usersFor(who, here, reading),
    };
  }

  function health() {
    return capacityHealth({
      settings: settings(), supported: support ? support.can : true, read: !!reader.last(), slowed: slowed.size, refused: [...refused.values()].filter((until) => until > now()).length,
    });
  }

  /** What the guard goes by and says now, for the machine's log (capacity-recorder.mjs). */
  function vitals() {
    const here = judge();
    const doc = store.get() || capacityEmpty();

    return {
      guard:   { level: here.effective, reason: here.reason, coming: here.coming.cores, waiting: doc.entries.length, slowed: slowed.size, api: reader.apiMs(), kubelet: reader.kubelet() },
      reading: reader.last(),
    };
  }

  return {
    admit, waiting, lineOf, linesOf, toolsOf, has, held, tick, act, leave, look, answer, pauseLook, health, judge, titleOf, woke, vitals,
    setupNote: (line) => capacitySetupNote(line, { level: line.level, most: settings().setupsAtOnce }),
    slowedNote: (workspace) => (places().some((place) => place.workspace === workspace && slowed.has(place.namespace)) ? CAPACITY_SLOWED_NOTE : ''),
  };
}
